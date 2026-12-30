import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  EstadoSuscripcion,
  Factura,
  Prisma,
  PrismaClient,
  Suscripcion,
  TipoEventoSuscripcion,
} from '@nv/db';
import {
  type CambiarVencimientoEntrada,
  type CancelarSuscripcionEntrada,
  ESTADOS_CAMBIO_VENCIMIENTO,
  DATOS_ACTIVACION,
  type ListarSuscripcionesEntrada,
  type Pagina,
  REGLAS_COBRO,
  type SuscripcionDetalle,
  type SuscripcionPublica,
  tienePermiso,
  type DevolucionSugerida,
} from '@nv/shared';
import { asignarAutomatico } from '../cuentas/stock-cuentas.js';
import { descartarAvisosDeCobro } from '../avisos/salidas-whatsapp.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import {
  datosDeServicio,
  INCLUIR_PLAN,
  planVendible,
  type PlanCompleto,
} from '../catalogo/catalogo.service.js';
import { Cifrador } from '../comun/cripto.js';
import { descifrarDatosSecretos, valoresDeDatos } from '../comun/datos-cliente.js';
import { LIMITE_REVELAR_CUENTA, sinLimiteRevelar } from '../cuentas/cuentas-comun.js';
import { LimitesService } from '../limites/limites.service.js';
import { FacturacionService } from '../cobros/facturacion.service.js';
import { alcanceClientes } from '../comun/alcance.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { numeroFactura } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { type Dec, sumarDuracion } from '../dinero/dinero.js';
import { DESFASE_CARACAS_MS } from '../automatizaciones/horario.js';
import { encolarTrabajo, TRABAJO } from '../automatizaciones/trabajos.js';
import { type OrigenEntrega, registrarEntrega, solicitarRevocacion } from '../entregas/registro.js';
import { INCLUIR_SUSCRIPCION, suscripcionDetalle, suscripcionPublica } from './presentacion.js';
import { exigirGestionDelCliente } from './canal-revendedor.js';
import { type Tx, DIA_MS, transicionInvalida, baseRenovacion } from './suscripciones-comun.js';

/** Llave del bloqueo que evita dos pasadas de vencimientos a la vez. */
const BLOQUEO_VENCIMIENTOS = 7_411_002;

/**
 * Ciclo de vida de las suscripciones (sección 5.9 de la arquitectura). Cada
 * transición bloquea la fila, comprueba el estado actual y deja un evento y
 * una entrada de auditoría en la misma transacción.
 */
@Injectable()
export class SuscripcionesService {
  private readonly logger = new Logger('Suscripciones');

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(FacturacionService) private readonly facturacion: FacturacionService,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(LimitesService) private readonly limites: LimitesService,
  ) {}

  async listar(
    auth: ContextoAuth,
    filtro: ListarSuscripcionesEntrada,
  ): Promise<Pagina<SuscripcionPublica>> {
    const where: Prisma.SuscripcionWhereInput = {
      cliente: alcanceClientes(auth),
      ...(filtro.estado ? { estado: filtro.estado } : {}),
      ...(filtro.clienteId ? { clienteId: filtro.clienteId } : {}),
      ...(filtro.planId ? { planId: filtro.planId } : {}),
      ...(filtro.vencenEnDias
        ? {
            estado: filtro.estado ?? { in: ['activa', 'en_gracia'] },
            venceEn: { lte: new Date(Date.now() + filtro.vencenEnDias * DIA_MS) },
          }
        : {}),
    };
    const [total, filas] = await Promise.all([
      this.prisma.suscripcion.count({ where }),
      this.prisma.suscripcion.findMany({
        where,
        include: INCLUIR_SUSCRIPCION,
        orderBy: filtro.vencenEnDias
          ? [{ venceEn: 'asc' }, { id: 'asc' }]
          : [{ creadoEn: 'desc' }, { id: 'asc' }],
        skip: (filtro.pagina - 1) * filtro.porPagina,
        take: filtro.porPagina,
      }),
    ]);
    return {
      elementos: filas.map((s) => suscripcionPublica(s, this.cifrador)),
      total,
      pagina: filtro.pagina,
      porPagina: filtro.porPagina,
    };
  }

  async obtener(auth: ContextoAuth, id: string): Promise<SuscripcionDetalle> {
    const s = await this.prisma.suscripcion.findFirst({
      where: { id, cliente: alcanceClientes(auth) },
      include: {
        ...INCLUIR_SUSCRIPCION,
        eventos: {
          orderBy: { creadoEn: 'desc' },
          include: { actor: { select: { id: true, nombre: true } } },
        },
      },
    });
    if (!s) throw Errores.noEncontrado('La suscripción');
    return suscripcionDetalle(s, this.cifrador);
  }

  /**
   * Calculadora de devolución: lo pagado en la última factura, repartido entre
   * los días que cubre (duración del plan × períodos pagados), por los días que
   * le quedan hasta el vencimiento. Solo sugiere: no devuelve nada.
   */
  async devolucion(
    auth: ContextoAuth,
    id: string,
    ahora = new Date(),
  ): Promise<DevolucionSugerida> {
    const s = await this.prisma.suscripcion.findFirst({
      where: { id, cliente: alcanceClientes(auth) },
      select: {
        venceEn: true,
        plan: { select: { duracionCantidad: true, duracionUnidad: true } },
        facturas: {
          where: { estado: 'pagada' },
          orderBy: [{ pagadaEn: 'desc' }, { creadoEn: 'desc' }],
          take: 1,
          select: {
            id: true,
            numero: true,
            total: true,
            moneda: true,
            totalUsd: true,
            periodos: true,
          },
        },
      },
    });
    if (!s) throw Errores.noEncontrado('La suscripción');
    const f = s.facturas[0] ?? null;
    let diasPeriodo = 1;
    if (s.venceEn) {
      const cantidad = s.plan.duracionCantidad * (f?.periodos ?? 1);
      const inicio = sumarDuracion(s.venceEn, -cantidad, s.plan.duracionUnidad);
      diasPeriodo = Math.max(1, Math.round((s.venceEn.getTime() - inicio.getTime()) / 86_400_000));
    }
    const diasRestantes = s.venceEn
      ? Math.min(
          diasPeriodo,
          Math.max(0, Math.ceil((s.venceEn.getTime() - ahora.getTime()) / 86_400_000)),
        )
      : 0;
    const parte = (total: Dec) => total.mul(diasRestantes).div(diasPeriodo).toFixed(2);
    return {
      factura: f
        ? {
            id: f.id,
            numero: numeroFactura(f.numero),
            total: f.total.toFixed(2),
            moneda: f.moneda,
            totalUsd: f.totalUsd.toFixed(2),
          }
        : null,
      diasPeriodo,
      diasRestantes,
      monto: f ? parte(f.total) : '0.00',
      montoUsd: f ? parte(f.totalUsd) : '0.00',
    };
  }

  /**
   * Datos que dio el cliente al comprar, con la contraseña de su cuenta
   * descifrada (activación en su correo). Con límite por hora y auditado.
   */
  async revelarDatos(
    auth: ContextoAuth,
    id: string,
    cliente: InfoCliente,
  ): Promise<{ datos: { etiqueta: string; valor: string }[] }> {
    if (!sinLimiteRevelar(auth)) {
      await this.limites.consumir(`revelar_datos:${auth.usuario.id}`, LIMITE_REVELAR_CUENTA);
    }
    const s = await this.prisma.suscripcion.findFirst({
      where: { id, cliente: alcanceClientes(auth) },
      select: {
        id: true,
        clienteId: true,
        datosCliente: true,
        plan: { select: { servicio: { select: { datosRequeridos: true } } } },
      },
    });
    if (!s) throw Errores.noEncontrado('La suscripción');
    const valores = descifrarDatosSecretos(
      this.cifrador,
      s.clienteId,
      valoresDeDatos(s.datosCliente),
    );
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'suscripcion.datos_vistos',
      entidad: 'suscripcion',
      entidadId: s.id,
      cliente,
    });
    const nombres = new Map(
      [...DATOS_ACTIVACION, ...datosDeServicio(s.plan.servicio.datosRequeridos)].map((d) => [
        d.clave,
        d.etiqueta,
      ]),
    );
    return {
      datos: Object.entries(valores).map(([clave, valor]) => ({
        etiqueta: nombres.get(clave) ?? clave,
        valor,
      })),
    };
  }

  async planContratable(tx: Tx, auth: ContextoAuth, planId: string): Promise<PlanCompleto> {
    const plan = await tx.plan.findFirst({
      where: {
        id: planId,
        ...planVendible,
        // El cliente solo contrata planes visibles; el equipo también los ocultos.
        ...(auth.usuario.rol === 'cliente' ? { visible: true } : {}),
      },
      include: INCLUIR_PLAN,
    });
    if (!plan) throw new ErrorApp(409, 'PLAN_NO_DISPONIBLE', 'Ese plan no está disponible.');
    return plan;
  }

  async pausar(auth: ContextoAuth, id: string, motivo: string, cliente: InfoCliente) {
    return this.transicion(auth, id, cliente, async (tx, s) => {
      if (s.estado !== 'activa' || !s.venceEn) {
        throw transicionInvalida('Solo se pausan suscripciones activas.');
      }
      const ahora = new Date();
      const restantes = Math.max(0, Math.floor((s.venceEn.getTime() - ahora.getTime()) / 1000));
      await tx.suscripcion.update({
        where: { id },
        data: { estado: 'pausada', pausadaEn: ahora, segundosRestantes: restantes },
      });
      return {
        tipo: 'pausa',
        motivo,
        accion: 'suscripcion.pausada',
        datos: { segundosRestantes: restantes },
      };
    });
  }

  /**
   * El equipo corrige a mano la fecha de vencimiento (día de Venezuela). Conserva la
   * hora que tenía; no emite facturas ni cobra. Si estaba en gracia y la nueva fecha
   * es futura, vuelve a activa. Queda en el historial y en la auditoría.
   */
  async cambiarVencimiento(
    auth: ContextoAuth,
    id: string,
    e: CambiarVencimientoEntrada,
    cliente: InfoCliente,
  ) {
    return this.transicion(auth, id, cliente, async (tx, s) => {
      exigirGestionDelCliente(auth, s);
      if (!(ESTADOS_CAMBIO_VENCIMIENTO as readonly string[]).includes(s.estado)) {
        throw transicionInvalida(
          'Solo se cambia la fecha de suscripciones activas o en periodo de gracia.',
        );
      }
      const [a, m, d] = e.venceEn.split('-').map(Number) as [number, number, number];
      // Hora del día (Caracas) que ya tenía; sin fecha previa, al final del día.
      const horaDelDia = s.venceEn
        ? (((s.venceEn.getTime() + DESFASE_CARACAS_MS) % DIA_MS) + DIA_MS) % DIA_MS
        : DIA_MS - 1000;
      const venceEn = new Date(Date.UTC(a, m - 1, d) - DESFASE_CARACAS_MS + horaDelDia);
      const estado = s.estado === 'en_gracia' && venceEn > new Date() ? 'activa' : s.estado;
      await tx.suscripcion.update({ where: { id }, data: { venceEn, estado } });
      return {
        tipo: 'ajuste_vencimiento',
        motivo: e.motivo,
        accion: 'suscripcion.vencimiento_cambiado',
        datos: {
          venceAntes: s.venceEn?.toISOString() ?? null,
          venceEn: venceEn.toISOString(),
          estado,
        },
      };
    });
  }

  async reanudar(auth: ContextoAuth, id: string, cliente: InfoCliente) {
    return this.transicion(auth, id, cliente, async (tx, s) => {
      if (s.estado !== 'pausada') throw transicionInvalida('La suscripción no está pausada.');
      const venceEn = new Date(Date.now() + (s.segundosRestantes ?? 0) * 1000);
      await tx.suscripcion.update({
        where: { id },
        data: { estado: 'activa', venceEn, pausadaEn: null, segundosRestantes: null },
      });
      return {
        tipo: 'reanudacion',
        motivo: null,
        accion: 'suscripcion.reanudada',
        datos: { venceEn: venceEn.toISOString() },
      };
    });
  }

  /**
   * El cliente solo programa la cancelación al vencimiento (o cancela en el acto
   * si aún no pagó). El equipo con permiso puede cancelar en el acto.
   */
  async cancelar(
    auth: ContextoAuth,
    id: string,
    e: CancelarSuscripcionEntrada,
    cliente: InfoCliente,
  ) {
    return this.transicion(auth, id, cliente, async (tx, s) => {
      exigirGestionDelCliente(auth, s);
      if (s.estado === 'cancelada') throw transicionInvalida('La suscripción ya está cancelada.');
      const puedeInmediata = tienePermiso(auth.usuario.rol, 'suscripciones.gestionar');
      const programable = ['activa', 'en_gracia'].includes(s.estado);
      const inmediata =
        s.estado === 'pendiente_pago' || !programable || (e.inmediata && puedeInmediata);
      if (inmediata && !puedeInmediata && s.estado !== 'pendiente_pago') {
        throw transicionInvalida(
          'Esta suscripción no se puede cancelar desde aquí. Escribe a soporte.',
        );
      }
      if (!inmediata) {
        if (s.cancelarAlVencer) throw transicionInvalida('La cancelación ya está programada.');
        await tx.suscripcion.update({ where: { id }, data: { cancelarAlVencer: true } });
        await this.anularFacturasAbiertas(tx, id, 'Cancelación programada', auth.usuario.id);
        return {
          tipo: 'cancelacion_programada',
          motivo: e.motivo,
          accion: 'suscripcion.cancelacion_programada',
          datos: { venceEn: s.venceEn?.toISOString() ?? null },
        };
      }
      await this.anularFacturasAbiertas(tx, id, 'Suscripción cancelada', auth.usuario.id);
      await tx.suscripcion.update({
        where: { id },
        data: { estado: 'cancelada', canceladaEn: new Date(), cancelarAlVencer: false },
      });
      await solicitarRevocacion(tx, id, `Suscripción cancelada: ${e.motivo}`);
      return {
        tipo: 'cancelacion',
        motivo: e.motivo,
        accion: 'suscripcion.cancelada',
        datos: { estadoAnterior: s.estado },
      };
    });
  }

  async revertirCancelacion(auth: ContextoAuth, id: string, cliente: InfoCliente) {
    return this.transicion(auth, id, cliente, async (tx, s) => {
      exigirGestionDelCliente(auth, s);
      if (!s.cancelarAlVencer || !['activa', 'en_gracia'].includes(s.estado)) {
        throw transicionInvalida('No hay una cancelación programada que revertir.');
      }
      // La que programó el equipo (un corte) no la revierte el cliente por su cuenta.
      if (auth.usuario.rol === 'cliente') {
        const ultima = await tx.eventoSuscripcion.findFirst({
          where: { suscripcionId: id, tipo: 'cancelacion_programada' },
          orderBy: { creadoEn: 'desc' },
          select: { actorId: true },
        });
        if (ultima && ultima.actorId !== auth.usuario.id) {
          throw transicionInvalida(
            'Esta suscripción la terminamos nosotros. Si quieres seguir, escríbenos a soporte.',
          );
        }
      }
      await tx.suscripcion.update({ where: { id }, data: { cancelarAlVencer: false } });
      return {
        tipo: 'cancelacion_revertida',
        motivo: null,
        accion: 'suscripcion.cancelacion_revertida',
        datos: {},
      };
    });
  }

  /**
   * Aplica una factura pagada: activa el alta o extiende el periodo. Se llama
   * dentro de la transacción que confirma el pago.
   */
  async aplicarPago(tx: Tx, factura: Factura, actorId: string | null): Promise<void> {
    if (!factura.suscripcionId) return;
    await this.aplicarPeriodo(
      tx,
      factura.suscripcionId,
      factura.concepto,
      actorId,
      { facturaId: factura.id },
      { periodos: factura.periodos, desdeHoy: factura.desdeHoy },
    );
  }

  /**
   * Activa un alta (el periodo empieza hoy) o extiende el periodo de una
   * renovación, y deja el evento. La usan los pagos de facturas y las compras
   * de revendedores con saldo (que no generan factura). Devuelve el evento o
   * null si la suscripción no existe.
   */
  async aplicarPeriodo(
    tx: Tx,
    suscripcionId: string,
    concepto: 'alta' | 'renovacion',
    actorId: string | null,
    datos: Prisma.InputJsonObject,
    opciones: { periodos: number; desdeHoy: boolean } = { periodos: 1, desdeHoy: false },
  ): Promise<TipoEventoSuscripcion | null> {
    const [s] = await tx.$queryRaw<
      Suscripcion[]
    >`SELECT id FROM suscripciones WHERE id = ${suscripcionId}::uuid FOR UPDATE`;
    if (!s) return null;
    const actual = await tx.suscripcion.findUniqueOrThrow({
      where: { id: suscripcionId },
      include: { plan: true },
    });
    const ahora = new Date();
    const { duracionUnidad: u } = actual.plan;
    const n = actual.plan.duracionCantidad * opciones.periodos;
    let tipo: TipoEventoSuscripcion;
    let data: Prisma.SuscripcionUpdateInput;
    let inicioPeriodo: Date;
    if (concepto === 'alta') {
      if (actual.estado !== 'pendiente_pago') {
        throw transicionInvalida('La suscripción de esta factura ya no espera el pago del alta.');
      }
      tipo = 'activacion';
      inicioPeriodo = ahora;
      data = { estado: 'activa', inicioEn: ahora, venceEn: sumarDuracion(ahora, n, u) };
    } else if (
      actual.estado === 'activa' ||
      actual.estado === 'en_gracia' ||
      actual.estado === 'suspendida' ||
      actual.estado === 'vencida'
    ) {
      tipo =
        actual.estado === 'activa' || actual.estado === 'en_gracia' ? 'renovacion' : 'recuperacion';
      const base = baseRenovacion(actual.venceEn, n, u, ahora, opciones.desdeHoy);
      inicioPeriodo = base;
      data = { estado: 'activa', venceEn: sumarDuracion(base, n, u), motivoSuspension: null };
    } else {
      throw transicionInvalida('La suscripción no admite una renovación en su estado actual.');
    }
    await tx.suscripcion.update({ where: { id: actual.id }, data });
    await this.evento(tx, actual.id, tipo, actorId, null, datos);
    // Alquiler desde Plataformas: el perfil (o la cuenta) libre y vigente se entrega solo.
    // Si no queda ninguno, sigue la entrega del proveedor y el equipo la asigna a mano.
    const automatica =
      tipo === 'renovacion' ? null : await asignarAutomatico(tx, this.auditoria, actual.id);
    // Entrega del servicio (fase 6): se crea en esta misma transacción con su trabajo.
    const origen: OrigenEntrega | null =
      typeof datos['facturaId'] === 'string'
        ? { tipo: 'factura', facturaId: datos['facturaId'] }
        : typeof datos['compraRevendedorId'] === 'string'
          ? { tipo: 'compra', compraRevendedorId: datos['compraRevendedorId'] }
          : null;
    if (origen && !automatica) {
      await registrarEntrega(tx, {
        origen,
        suscripcionId: actual.id,
        concepto,
        periodo: {
          inicio: inicioPeriodo,
          fin: data.venceEn instanceof Date ? data.venceEn : null,
        },
      });
    }
    // Ya pagó: los avisos de cobro que esperan turno en WhatsApp no deben salir.
    if (concepto === 'renovacion') await descartarAvisosDeCobro(tx, actual.id);
    // Si estaba en gracia ya le llega el de reactivación, con la misma fecha.
    if (
      concepto === 'renovacion' &&
      actual.estado === 'activa' &&
      actual.revendedorId === null &&
      data.venceEn instanceof Date
    ) {
      await encolarTrabajo(tx, {
        tipo: TRABAJO.avisoSuscripcion,
        carga: { automatizacion: 'renovacion_guardada', suscripcionId: actual.id },
        claveUnica: `renovacion_guardada:${actual.id}:${data.venceEn.toISOString()}`,
      });
    }
    // Vuelve a estar activa tras la gracia o una suspensión: aviso de reactivación
    // (bandeja de salida: se encola en la misma transacción que el pago).
    if (
      ['en_gracia', 'suspendida', 'vencida'].includes(actual.estado) &&
      actual.revendedorId === null &&
      data.venceEn instanceof Date
    ) {
      await encolarTrabajo(tx, {
        tipo: TRABAJO.avisoSuscripcion,
        carga: { automatizacion: 'aviso_recuperacion', suscripcionId: actual.id },
        claveUnica: `aviso_recuperacion:${actual.id}:${data.venceEn.toISOString()}`,
      });
    }
    return tipo;
  }

  /**
   * Vencimientos, gracia y suspensión. Los avisos de gracia y suspensión se
   * encolan en la misma transacción y los envía el trabajador.
   * Devuelve cuántas suscripciones cambiaron de estado.
   */
  async aplicarVencimientos(ahora = new Date()): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const [bloqueo] = await tx.$queryRaw<
          { ok: boolean }[]
        >`SELECT pg_try_advisory_xact_lock(${BLOQUEO_VENCIMIENTOS}::bigint) AS ok`;
        if (!bloqueo?.ok) return 0;
        const finGracia = new Date(ahora.getTime() - REGLAS_COBRO.diasGracia * DIA_MS);
        const finSuspension = new Date(
          ahora.getTime() - (REGLAS_COBRO.diasGracia + REGLAS_COBRO.diasSuspension) * DIA_MS,
        );
        const pasos: {
          where: Prisma.SuscripcionWhereInput;
          a: EstadoSuscripcion;
          tipo: TipoEventoSuscripcion;
          motivo: string;
        }[] = [
          {
            where: {
              estado: { in: ['activa', 'en_gracia'] },
              cancelarAlVencer: true,
              venceEn: { lte: ahora },
            },
            a: 'cancelada',
            tipo: 'cancelacion',
            motivo: 'Cancelación programada al vencer',
          },
          {
            where: { estado: 'activa', venceEn: { lte: ahora } },
            a: 'en_gracia',
            tipo: 'vencimiento',
            motivo: 'Venció el periodo pagado',
          },
          {
            where: { estado: 'en_gracia', venceEn: { lte: finGracia } },
            a: 'suspendida',
            tipo: 'suspension',
            motivo: `Sin pago tras ${REGLAS_COBRO.diasGracia} días de gracia`,
          },
          {
            where: { estado: 'suspendida', venceEn: { lte: finSuspension } },
            a: 'vencida',
            tipo: 'vencimiento',
            motivo: `Suspendida más de ${REGLAS_COBRO.diasSuspension} días`,
          },
        ];
        let cambios = 0;
        for (const paso of pasos) {
          const filas = await tx.suscripcion.findMany({
            // Las compras únicas (recargas, paquetes, pases, tarjetas) no vencen.
            where: { ...paso.where, plan: { tipo: 'suscripcion' } },
            select: { id: true, estado: true, venceEn: true, revendedorId: true },
            take: 500,
          });
          for (const f of filas) {
            await tx.suscripcion.update({
              where: { id: f.id },
              data: {
                estado: paso.a,
                ...(paso.a === 'cancelada' ? { canceladaEn: ahora, cancelarAlVencer: false } : {}),
              },
            });
            if (paso.a === 'cancelada') {
              await this.anularFacturasAbiertas(tx, f.id, paso.motivo, null);
            }
            // Fin del servicio: se anulan las entregas pendientes y se revocan las del proveedor.
            if (paso.a === 'cancelada' || paso.a === 'vencida') {
              await solicitarRevocacion(tx, f.id, paso.motivo, ahora);
            }
            await this.evento(tx, f.id, paso.tipo, null, paso.motivo, { de: f.estado, a: paso.a });
            // Avisos de gracia y suspensión: se encolan en la misma transacción que el cambio.
            const aviso =
              paso.a === 'en_gracia'
                ? 'aviso_gracia'
                : paso.a === 'suspendida'
                  ? 'aviso_suspension'
                  : null;
            if (aviso && f.revendedorId === null) {
              await encolarTrabajo(tx, {
                tipo: TRABAJO.avisoSuscripcion,
                carga: { automatizacion: aviso, suscripcionId: f.id },
                claveUnica: `${aviso}:${f.id}:${f.venceEn?.toISOString() ?? 'sin-fecha'}`,
              });
            }
            await this.auditoria.registrar(
              {
                actorTipo: 'sistema',
                accion: `suscripcion.${paso.a}`,
                entidad: 'suscripcion',
                entidadId: f.id,
                antes: { estado: f.estado },
                despues: { estado: paso.a, motivo: paso.motivo },
              },
              tx,
            );
            cambios += 1;
          }
        }
        if (cambios > 0) this.logger.log(`Vencimientos aplicados: ${cambios}`);
        return cambios;
      },
      { timeout: 60_000 },
    );
  }

  /** Anula las facturas emitidas de una suscripción (si no tienen un pago en revisión). */
  async anularFacturasAbiertas(
    tx: Tx,
    suscripcionId: string,
    motivo: string,
    actorId: string | null,
  ) {
    const abiertas = await tx.factura.findMany({
      where: { suscripcionId, estado: 'emitida' },
      include: { pagos: { where: { estado: 'en_revision' }, select: { id: true } } },
    });
    for (const f of abiertas) {
      if (f.pagos.length > 0) {
        throw new ErrorApp(
          409,
          'PAGO_EN_REVISION',
          'Hay un pago en revisión para esta suscripción. Resuélvelo antes de cancelarla.',
        );
      }
      await tx.factura.update({
        where: { id: f.id },
        data: {
          estado: 'anulada',
          anuladaEn: new Date(),
          motivoAnulacion: motivo,
          anuladaPorId: actorId,
        },
      });
      await this.facturacion.liberarCupon(tx, f.id);
    }
  }

  private async transicion(
    auth: ContextoAuth,
    id: string,
    cliente: InfoCliente,
    fn: (
      tx: Tx,
      s: Suscripcion,
    ) => Promise<{
      tipo: TipoEventoSuscripcion;
      motivo: string | null;
      accion: string;
      datos: Prisma.InputJsonObject;
    }>,
  ): Promise<SuscripcionPublica> {
    return this.prisma.$transaction(async (tx) => {
      const s = await this.bloquear(tx, auth, id);
      const r = await fn(tx, s);
      await this.evento(tx, id, r.tipo, auth.usuario.id, r.motivo, r.datos);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: r.accion,
          entidad: 'suscripcion',
          entidadId: id,
          antes: { estado: s.estado, cancelarAlVencer: s.cancelarAlVencer },
          despues: { ...r.datos, ...(r.motivo ? { motivo: r.motivo } : {}) },
          cliente,
        },
        tx,
      );
      return suscripcionPublica(await this.cargar(tx, id), this.cifrador);
    });
  }

  async bloquear(tx: Tx, auth: ContextoAuth, id: string): Promise<Suscripcion> {
    const visible = await tx.suscripcion.findFirst({
      where: { id, cliente: alcanceClientes(auth) },
      select: { id: true },
    });
    if (!visible) throw Errores.noEncontrado('La suscripción');
    await tx.$queryRaw`SELECT id FROM suscripciones WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.suscripcion.findUniqueOrThrow({ where: { id } });
  }

  cargar(tx: Tx, id: string) {
    return tx.suscripcion.findUniqueOrThrow({ where: { id }, include: INCLUIR_SUSCRIPCION });
  }

  async evento(
    tx: Tx,
    suscripcionId: string,
    tipo: TipoEventoSuscripcion,
    actorId: string | null,
    motivo: string | null,
    datos: Prisma.InputJsonObject,
  ) {
    await tx.eventoSuscripcion.create({
      data: { suscripcionId, tipo, actorId, motivo, datos },
    });
  }
}
