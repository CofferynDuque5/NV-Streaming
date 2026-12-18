import { Inject, Injectable } from '@nestjs/common';
import type { EstadoRevendedor, Prisma, PrismaClient, Revendedor } from '@nv/db';
import type {
  AsignarClientesEntrada,
  ClienteLibre,
  CompletarFichaRevendedorEntrada,
  RevendedorSinFicha,
  ClienteDeRevendedor,
  ActualizarRevendedorEntrada,
  AprobarRevendedorEntrada,
  ListarRevendedoresEntrada,
  MiSolicitudRevendedor,
  Pagina,
  ResumenProgramaRevendedores,
  RevendedorDetalle,
  ResponsableGestor,
  ResultadoServiciosDeCliente,
  ResultadoVincularResponsable,
  RevendedorResumen,
  SolicitudRevendedorEntrada,
  VincularResponsableEntrada,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { SesionesService } from '../auth/sesiones.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import { CERO } from '../dinero/dinero.js';
import { LimitesService } from '../limites/limites.service.js';
import { bloquearRevendedor, type Tx } from './libro-mayor.js';
import { INCLUIR_REVENDEDOR, miSolicitud, revendedorResumen } from './presentacion.js';
import { pasarServiciosPropios, serviciosPropiosSueltos } from './servicios-propios.js';

/** Solicitudes por persona y día (reenviar tras un rechazo cuenta como otra). */
const LIMITE_SOLICITUDES = { maximo: 5, ventanaSegundos: 24 * 3600 };

const transicionInvalida = (mensaje: string) =>
  new ErrorApp(409, 'TRANSICION_NO_PERMITIDA', mensaje);

/** Inicio del mes en curso en Venezuela (UTC−4). */
export function inicioMesVenezuela(ahora = new Date()): Date {
  const local = new Date(ahora.getTime() - 4 * 3600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) + 4 * 3600_000);
}

/**
 * Solicitudes y ciclo de vida de los revendedores: un cliente solicita, la
 * administración aprueba (asignando nivel y cambiando su rol), rechaza,
 * suspende o reactiva. Cada transición bloquea la fila y queda auditada.
 */
/**
 * Suscripciones sin revendedor de clientes que ya están en su cartera (por ejemplo,
 * cupos importados o agregados después de pasar al cliente).
 */
const suscripcionesSueltas = (revendedorId: string): Prisma.SuscripcionWhereInput => ({
  revendedorId: null,
  cliente: { revendedorId },
});

@Injectable()
export class RevendedoresService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(SesionesService) private readonly sesiones: SesionesService,
    @Inject(LimitesService) private readonly limites: LimitesService,
  ) {}

  // ── Solicitud (cliente) ────────────────────────────────────────────────────

  async miSolicitud(auth: ContextoAuth): Promise<MiSolicitudRevendedor | null> {
    const r = await this.prisma.revendedor.findUnique({ where: { usuarioId: auth.usuario.id } });
    return r ? miSolicitud(r) : null;
  }

  /** Una ficha por persona. Tras un rechazo puede volver a solicitar: la ficha vuelve a revisión. */
  async solicitar(
    auth: ContextoAuth,
    e: SolicitudRevendedorEntrada,
    cliente: InfoCliente,
  ): Promise<MiSolicitudRevendedor> {
    await this.limites.consumir(`revendedor:solicitud:${auth.usuario.id}`, LIMITE_SOLICITUDES);
    const datos = {
      nombreComercial: e.nombreComercial,
      documento: e.documento ?? null,
      telefono: e.telefono ?? null,
      pais: e.pais,
      mensaje: e.mensaje ?? null,
    };
    const r = await this.prisma.$transaction(async (tx) => {
      // Serializa dos envíos simultáneos de la misma persona.
      await tx.$queryRaw`SELECT id FROM usuarios WHERE id = ${auth.usuario.id}::uuid FOR UPDATE`;
      const previa = await tx.revendedor.findUnique({ where: { usuarioId: auth.usuario.id } });
      let r: Revendedor;
      if (previa) {
        if (previa.estado !== 'rechazado') {
          throw new ErrorApp(
            409,
            'SOLICITUD_EXISTENTE',
            previa.estado === 'solicitud'
              ? 'Ya enviaste tu solicitud: la estamos revisando.'
              : 'Tu cuenta ya es de revendedor.',
          );
        }
        r = await tx.revendedor.update({
          where: { id: previa.id },
          data: {
            ...datos,
            estado: 'solicitud',
            motivoEstado: null,
            revisadoPorId: null,
            revisadoEn: null,
          },
        });
      } else {
        r = await tx.revendedor.create({ data: { ...datos, usuarioId: auth.usuario.id } });
      }
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: previa ? 'revendedor.solicitud_reenviada' : 'revendedor.solicitado',
          entidad: 'revendedor',
          entidadId: r.id,
          ...(previa ? { antes: { estado: previa.estado, motivo: previa.motivoEstado } } : {}),
          despues: { ...datos, estado: 'solicitud' },
          cliente,
        },
        tx,
      );
      return r;
    });
    return miSolicitud(r);
  }

  // ── Consulta (equipo) ──────────────────────────────────────────────────────

  async listar(filtro: ListarRevendedoresEntrada): Promise<Pagina<RevendedorResumen>> {
    const where: Prisma.RevendedorWhereInput = {
      ...(filtro.estado ? { estado: filtro.estado } : {}),
      ...(filtro.busqueda
        ? {
            OR: [
              { nombreComercial: { contains: filtro.busqueda, mode: 'insensitive' } },
              { documento: { contains: filtro.busqueda, mode: 'insensitive' } },
              { usuario: { correo: { contains: filtro.busqueda.toLowerCase() } } },
              { usuario: { nombre: { contains: filtro.busqueda, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [total, filas] = await Promise.all([
      this.prisma.revendedor.count({ where }),
      this.prisma.revendedor.findMany({
        where,
        include: INCLUIR_REVENDEDOR,
        // Las solicitudes se atienden por orden de llegada.
        orderBy:
          filtro.estado === 'solicitud'
            ? [{ creadoEn: 'asc' }, { id: 'asc' }]
            : [{ creadoEn: 'desc' }, { id: 'asc' }],
        skip: (filtro.pagina - 1) * filtro.porPagina,
        take: filtro.porPagina,
      }),
    ]);
    return {
      elementos: filas.map(revendedorResumen),
      total,
      pagina: filtro.pagina,
      porPagina: filtro.porPagina,
    };
  }

  async obtener(id: string, tx: Tx | PrismaClient = this.prisma): Promise<RevendedorDetalle> {
    const r = await tx.revendedor.findUnique({
      where: { id },
      include: {
        ...INCLUIR_REVENDEDOR,
        revisadoPor: { select: { id: true, nombre: true } },
        _count: {
          select: {
            clientes: true,
            compras: { where: { estado: 'completada' } },
            recargas: { where: { estado: 'en_revision' } },
            suscripciones: { where: { estado: { in: ['activa', 'en_gracia'] } } },
          },
        },
      },
    });
    if (!r) throw Errores.noEncontrado('El revendedor');
    const serviciosDeCliente = await tx.suscripcion.count({
      where: serviciosPropiosSueltos(r.id, r.usuarioId),
    });
    return {
      ...revendedorResumen(r),
      documento: r.documento,
      telefono: r.telefono,
      mensaje: r.mensaje,
      motivoEstado: r.motivoEstado,
      revisadoPor: r.revisadoPor,
      clientes: r._count.clientes,
      suscripcionesActivas: r._count.suscripciones,
      compras: r._count.compras,
      recargasEnRevision: r._count.recargas,
      serviciosDeCliente,
    };
  }

  /**
   * Pasa a su cartera los servicios que tenía como cliente antes de ser revendedor
   * (se registró como cliente y luego le cambiaron el rol): sin esto no le salen.
   */
  async pasarServiciosDeCliente(
    auth: ContextoAuth,
    id: string,
    cliente: InfoCliente,
  ): Promise<ResultadoServiciosDeCliente> {
    return this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, id);
      const hecho = await pasarServiciosPropios(tx, r);
      if (hecho.clienteId) {
        await this.auditoria.registrar(
          {
            actorId: auth.usuario.id,
            accion: 'revendedor.servicios_propios_pasados',
            entidad: 'revendedor',
            entidadId: id,
            despues: hecho,
            cliente,
          },
          tx,
        );
      }
      return { suscripciones: hecho.suscripciones };
    });
  }

  /** Clientes finales del revendedor con sus suscripciones (la «lista por responsable» del Gestor). */
  /** Responsables del Gestor (texto libre de cada cliente) que aún tienen clientes sin revendedor. */
  async responsablesGestor(): Promise<ResponsableGestor[]> {
    const filas = await this.prisma.cliente.groupBy({
      by: ['responsable'],
      where: { responsable: { not: null }, revendedorId: null },
      _count: { _all: true },
    });
    return filas
      .filter((f): f is typeof f & { responsable: string } => Boolean(f.responsable?.trim()))
      .map((f) => ({ responsable: f.responsable, clientes: f._count._all }))
      .sort((a, b) => a.responsable.localeCompare(b.responsable, 'es'));
  }

  /**
   * Clientes sin revendedor cuyo nombre o contacto coincide (sin importar
   * mayúsculas), para los que no se pudieron pasar por su responsable. No
   * incluye la ficha de cliente del propio revendedor.
   */
  /**
   * Busca clientes por nombre (palabra por palabra, sin importar mayúsculas), número o
   * responsable, tengan o no revendedor: así se ve de quién es cada uno y con qué
   * responsable quedó. Solo se pueden asignar los libres, o los suyos que aún tienen
   * suscripciones sin revendedor.
   */
  async buscarClientesLibres(id: string, q: string): Promise<ClienteLibre[]> {
    const r = await this.prisma.revendedor.findUnique({
      where: { id },
      select: { usuarioId: true },
    });
    if (!r) throw Errores.noEncontrado('El revendedor');
    const palabras = q.split(/\s+/).filter(Boolean).slice(0, 6);
    const filas = await this.prisma.cliente.findMany({
      where: {
        OR: [{ usuarioId: null }, { usuarioId: { not: r.usuarioId } }],
        AND: [
          {
            OR: [
              {
                AND: palabras.map((p) => ({
                  nombre: { contains: p, mode: 'insensitive' as const },
                })),
              },
              { contactos: { some: { valor: { contains: q, mode: 'insensitive' } } } },
              { responsable: { contains: q, mode: 'insensitive' } },
            ],
          },
        ],
      },
      select: {
        id: true,
        nombre: true,
        responsable: true,
        revendedor: { select: { id: true, nombreComercial: true } },
        contactos: {
          where: { tipo: { in: ['whatsapp', 'telefono', 'telegram'] } },
          select: { valor: true },
          orderBy: { creadoEn: 'asc' },
          take: 1,
        },
        suscripciones: {
          where: { estado: { in: ['activa', 'en_gracia', 'suspendida', 'pausada'] } },
          select: {
            revendedorId: true,
            plan: { select: { servicio: { select: { nombre: true } } } },
          },
          take: 30,
        },
      },
      orderBy: { nombre: 'asc' },
      take: 40,
    });
    return filas.map((c) => ({
      id: c.id,
      nombre: c.nombre,
      responsable: c.responsable,
      contacto: c.contactos[0]?.valor ?? null,
      servicios: [...new Set(c.suscripciones.map((s) => s.plan.servicio.nombre))],
      revendedor: c.revendedor
        ? { id: c.revendedor.id, nombre: c.revendedor.nombreComercial }
        : null,
      sinRevendedor: c.suscripciones.filter((s) => s.revendedorId === null).length,
    }));
  }

  /**
   * Pasa a la cartera del revendedor los clientes elegidos a mano (y les pone
   * el revendedor a sus suscripciones sin revendedor). No toca clientes que ya
   * son de otro revendedor ni su propia ficha.
   */
  async asignarClientes(
    auth: ContextoAuth,
    id: string,
    e: AsignarClientesEntrada,
    cliente: InfoCliente,
  ): Promise<ResultadoVincularResponsable> {
    return this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, id);
      if (r.estado !== 'aprobado') {
        throw transicionInvalida('Primero aprueba al revendedor.');
      }
      const elegibles: Prisma.ClienteWhereInput = {
        id: { in: e.clienteIds },
        OR: [{ usuarioId: null }, { usuarioId: { not: r.usuarioId } }],
      };
      const [libres, deOtro] = await Promise.all([
        tx.cliente.findMany({ where: { ...elegibles, revendedorId: null }, select: { id: true } }),
        tx.cliente.count({ where: { ...elegibles, revendedorId: { not: null, notIn: [id] } } }),
      ]);
      const ids = libres.map((c) => c.id);
      const sueltas = await tx.suscripcion.count({ where: suscripcionesSueltas(id) });
      if (ids.length === 0 && sueltas === 0) {
        return { aplicado: false, clientes: 0, suscripciones: 0, deOtroRevendedor: deOtro };
      }
      const susc: Prisma.SuscripcionWhereInput = { clienteId: { in: ids }, revendedorId: null };
      const suscripciones =
        (ids.length ? await tx.suscripcion.count({ where: susc }) : 0) + sueltas;
      if (ids.length) {
        await tx.cliente.updateMany({ where: { id: { in: ids } }, data: { revendedorId: id } });
        await tx.suscripcion.updateMany({ where: susc, data: { revendedorId: id } });
      }
      await tx.suscripcion.updateMany({
        where: suscripcionesSueltas(id),
        data: { revendedorId: id },
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'revendedor.cartera_vinculada',
          entidad: 'revendedor',
          entidadId: id,
          despues: { manual: true, clientes: ids, suscripciones },
          cliente,
        },
        tx,
      );
      return { aplicado: true, clientes: ids.length, suscripciones, deOtroRevendedor: deOtro };
    });
  }

  /**
   * Pasa a la cartera del revendedor sus clientes del Gestor, reconocidos como en el
   * Gestor: por el responsable (sin importar mayúsculas), por el número de WhatsApp
   * (mismos dígitos, o los mismos 10 últimos si a uno le falta el código de país) o por
   * el usuario de Telegram de su contacto. Les pone el revendedor a sus suscripciones,
   * así ve sus accesos al entrar. Con responsable «Cliente» es venta directa: no pasa
   * por número ni por Telegram. No toca clientes que ya son de otro revendedor ni su
   * propia ficha, ni borra ni cambia otros datos. Con `aplicar: false` solo cuenta.
   */
  async vincularResponsable(
    auth: ContextoAuth,
    id: string,
    e: VincularResponsableEntrada,
    cliente: InfoCliente,
  ): Promise<ResultadoVincularResponsable> {
    return this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, id);
      if (r.estado !== 'aprobado') {
        throw transicionInvalida('Primero aprueba al revendedor.');
      }
      const nombres = [...new Set(e.responsables.map((n) => n.trim()))];
      const numeros = [...new Set(e.whatsapps)];
      const ultimos = [...new Set(numeros.filter((n) => n.length >= 10).map((n) => n.slice(-10)))];
      const telegrams = [...new Set(e.telegrams)];

      const porWhatsapp = new Set<string>();
      if (numeros.length) {
        const filas = await tx.$queryRaw<{ cliente_id: string }[]>`
          SELECT DISTINCT cliente_id::text AS cliente_id FROM (
            SELECT cliente_id, regexp_replace(valor, '\\D', '', 'g') AS d
            FROM contactos_cliente WHERE tipo::text IN ('whatsapp', 'telefono')
          ) c
          WHERE d = ANY(${numeros}::text[])
             OR (length(d) >= 10 AND right(d, 10) = ANY(${ultimos}::text[]))`;
        for (const f of filas) porWhatsapp.add(f.cliente_id);
      }
      const porTelegram = new Set<string>();
      if (telegrams.length) {
        const filas = await tx.$queryRaw<{ cliente_id: string }[]>`
          SELECT DISTINCT cliente_id::text AS cliente_id FROM contactos_cliente
          WHERE tipo::text = 'telegram'
            AND lower(regexp_replace(regexp_replace(trim(valor), '^(https?://)?(t|telegram)\\.me/', '', 'i'), '^@', ''))
                = ANY(${telegrams}::text[])`;
        for (const f of filas) porTelegram.add(f.cliente_id);
      }
      const porContacto = [...new Set([...porWhatsapp, ...porTelegram])];

      const coincide: Prisma.ClienteWhereInput[] = [];
      if (nombres.length) {
        coincide.push({
          OR: nombres.map((n) => ({ responsable: { equals: n, mode: 'insensitive' } })),
        });
      }
      if (porContacto.length) {
        coincide.push({
          id: { in: porContacto },
          // Venta directa: el número o el Telegram no la pasan a un revendedor.
          NOT: { responsable: { equals: 'cliente', mode: 'insensitive' } },
        });
      }
      if (coincide.length === 0) {
        return {
          aplicado: false,
          clientes: 0,
          suscripciones: 0,
          deOtroRevendedor: 0,
          porDato: { responsable: 0, whatsapp: 0, telegram: 0 },
        };
      }
      const suyos: Prisma.ClienteWhereInput = {
        AND: [
          { OR: coincide },
          // Su propia ficha de cliente no entra en su cartera (los importados no tienen usuario).
          { OR: [{ usuarioId: null }, { usuarioId: { not: r.usuarioId } }] },
        ],
      };
      const [libres, deOtro] = await Promise.all([
        tx.cliente.findMany({
          where: { ...suyos, revendedorId: null },
          select: { id: true, responsable: true },
        }),
        tx.cliente.count({
          where: { ...suyos, revendedorId: { not: null, notIn: [id] } },
        }),
      ]);
      const ids = libres.map((c) => c.id);
      const minusculas = new Set(nombres.map((n) => n.toLowerCase()));
      const porDato = {
        responsable: libres.filter((c) =>
          minusculas.has((c.responsable ?? '').trim().toLowerCase()),
        ).length,
        whatsapp: libres.filter((c) => porWhatsapp.has(c.id)).length,
        telegram: libres.filter((c) => porTelegram.has(c.id)).length,
      };
      const susc: Prisma.SuscripcionWhereInput = { clienteId: { in: ids }, revendedorId: null };
      // También las suscripciones sin revendedor de clientes que ya son de su cartera
      // (agregadas o importadas después de pasarlos): sin esto no salían en sus accesos.
      const sueltas = await tx.suscripcion.count({ where: suscripcionesSueltas(id) });
      const suscripciones =
        (ids.length ? await tx.suscripcion.count({ where: susc }) : 0) + sueltas;
      if (!e.aplicar || (ids.length === 0 && sueltas === 0)) {
        return {
          aplicado: false,
          clientes: ids.length,
          suscripciones,
          deOtroRevendedor: deOtro,
          porDato,
        };
      }
      if (ids.length) {
        await tx.cliente.updateMany({ where: { id: { in: ids } }, data: { revendedorId: id } });
        await tx.suscripcion.updateMany({ where: susc, data: { revendedorId: id } });
      }
      await tx.suscripcion.updateMany({
        where: suscripcionesSueltas(id),
        data: { revendedorId: id },
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'revendedor.cartera_vinculada',
          entidad: 'revendedor',
          entidadId: id,
          despues: {
            responsables: nombres,
            whatsapps: numeros,
            telegrams,
            clientes: ids,
            suscripciones,
          },
          cliente,
        },
        tx,
      );
      return {
        aplicado: true,
        clientes: ids.length,
        suscripciones,
        deOtroRevendedor: deOtro,
        porDato,
      };
    });
  }

  async clientes(id: string): Promise<ClienteDeRevendedor[]> {
    const r = await this.prisma.revendedor.findUnique({ where: { id }, select: { id: true } });
    if (!r) throw Errores.noEncontrado('El revendedor');
    const filas = await this.prisma.cliente.findMany({
      where: { revendedorId: id },
      select: {
        id: true,
        nombre: true,
        correo: true,
        estado: true,
        contactos: { where: { tipo: 'whatsapp' }, select: { valor: true }, take: 1 },
        suscripciones: {
          where: { estado: { notIn: ['cancelada', 'vencida'] } },
          select: {
            id: true,
            estado: true,
            venceEn: true,
            plan: { select: { nombre: true, servicio: { select: { nombre: true } } } },
          },
          orderBy: { venceEn: { sort: 'asc', nulls: 'last' } },
        },
      },
      orderBy: [{ estado: 'asc' }, { nombre: 'asc' }],
      take: 1000,
    });
    return filas.map((c) => ({
      id: c.id,
      nombre: c.nombre,
      correo: c.correo,
      whatsapp: c.contactos[0]?.valor ?? null,
      estado: c.estado,
      suscripciones: c.suscripciones.map((s) => ({
        id: s.id,
        servicio: s.plan.servicio.nombre,
        plan: s.plan.nombre,
        estado: s.estado,
        venceEn: s.venceEn?.toISOString() ?? null,
      })),
    }));
  }

  async resumenPrograma(ahora = new Date()): Promise<ResumenProgramaRevendedores> {
    const inicioMes = inicioMesVenezuela(ahora);
    const [porEstado, recargasEnRevision, recargasMes, saldo, comprasMes] = await Promise.all([
      this.prisma.revendedor.groupBy({ by: ['estado'], _count: { _all: true } }),
      this.prisma.recargaSaldo.count({ where: { estado: 'en_revision' } }),
      this.prisma.recargaSaldo.aggregate({
        where: { estado: 'confirmada', revisadoEn: { gte: inicioMes } },
        _sum: { montoUsd: true },
      }),
      this.prisma.revendedor.aggregate({ _sum: { saldoUsd: true } }),
      this.prisma.compraRevendedor.count({
        where: { estado: 'completada', creadoEn: { gte: inicioMes } },
      }),
    ]);
    const cuenta = (e: EstadoRevendedor) => porEstado.find((f) => f.estado === e)?._count._all ?? 0;
    return {
      solicitudes: cuenta('solicitud'),
      aprobados: cuenta('aprobado'),
      suspendidos: cuenta('suspendido'),
      recargasEnRevision,
      recargasMesUsd: (recargasMes._sum.montoUsd ?? CERO).toFixed(2),
      saldoTotalUsd: (saldo._sum.saldoUsd ?? CERO).toFixed(2),
      comprasMes,
    };
  }

  // ── Gestión (administración) ───────────────────────────────────────────────

  /**
   * Aprueba la solicitud: asigna el nivel, cambia el rol de la cuenta a
   * revendedor y cierra sus sesiones (al volver a entrar deberá configurar la
   * verificación en dos pasos). Su ficha de cliente pasa a su cartera con sus
   * suscripciones propias, para que las vea y las renueve desde su panel.
   */
  async aprobar(
    auth: ContextoAuth,
    id: string,
    e: AprobarRevendedorEntrada,
    cliente: InfoCliente,
  ): Promise<RevendedorDetalle> {
    const usuarioId = await this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, id);
      if (r.estado !== 'solicitud') {
        throw transicionInvalida('Solo se aprueban solicitudes pendientes.');
      }
      await this.exigirNivelActivo(tx, e.nivelId);
      await tx.$queryRaw`SELECT id FROM usuarios WHERE id = ${r.usuarioId}::uuid FOR UPDATE`;
      const usuario = await tx.usuario.findUniqueOrThrow({ where: { id: r.usuarioId } });
      if (usuario.rol !== 'cliente' || usuario.estado !== 'activo') {
        throw new ErrorApp(
          409,
          'CUENTA_NO_APTA',
          'La cuenta de esta persona ya no es de un cliente activo. Revísala en Equipo y usuarios.',
        );
      }
      const ahora = new Date();
      await tx.revendedor.update({
        where: { id },
        data: {
          estado: 'aprobado',
          nivelId: e.nivelId,
          limiteDiarioCompras: e.limiteDiarioCompras ?? null,
          motivoEstado: null,
          revisadoPorId: auth.usuario.id,
          revisadoEn: ahora,
        },
      });
      await tx.usuario.update({ where: { id: usuario.id }, data: { rol: 'revendedor' } });
      const propios = await pasarServiciosPropios(tx, r);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'revendedor.aprobado',
          entidad: 'revendedor',
          entidadId: id,
          antes: { estado: r.estado },
          despues: {
            estado: 'aprobado',
            nivelId: e.nivelId,
            limiteDiarioCompras: e.limiteDiarioCompras ?? null,
            serviciosDeCliente: propios.suscripciones,
          },
          cliente,
        },
        tx,
      );
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'usuario.rol_cambiado',
          entidad: 'usuario',
          entidadId: usuario.id,
          antes: { rol: usuario.rol },
          despues: { rol: 'revendedor', motivo: 'Solicitud de revendedor aprobada' },
          cliente,
        },
        tx,
      );
      return usuario.id;
    });
    // Con el rol nuevo cambian los permisos y se exige la verificación en dos pasos.
    await this.sesiones.revocarTodas(usuarioId);
    return this.obtener(id);
  }

  /**
   * Cuentas con rol Revendedor sin ficha: entraron por una invitación de Equipo y usuarios
   * (o un cambio de rol) en lugar de solicitar. Sin ficha no tienen nivel, saldo ni cartera.
   */
  async sinFicha(): Promise<RevendedorSinFicha[]> {
    const filas = await this.prisma.usuario.findMany({
      where: { rol: 'revendedor', revendedor: { is: null } },
      select: { id: true, nombre: true, correo: true, creadoEn: true },
      orderBy: { creadoEn: 'asc' },
    });
    return filas.map((u) => ({
      usuarioId: u.id,
      nombre: u.nombre,
      correo: u.correo,
      creadoEn: u.creadoEn.toISOString(),
    }));
  }

  /** Crea, ya aprobada, la ficha de una cuenta con rol Revendedor que no la tiene. */
  async completarFicha(
    auth: ContextoAuth,
    usuarioId: string,
    e: CompletarFichaRevendedorEntrada,
    cliente: InfoCliente,
  ): Promise<RevendedorDetalle> {
    const id = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM usuarios WHERE id = ${usuarioId}::uuid FOR UPDATE`;
      const usuario = await tx.usuario.findUnique({
        where: { id: usuarioId },
        include: { revendedor: { select: { id: true } } },
      });
      if (!usuario) throw Errores.noEncontrado('La cuenta');
      if (usuario.rol !== 'revendedor') {
        throw new ErrorApp(409, 'CUENTA_NO_APTA', 'Esta cuenta no tiene el rol Revendedor.');
      }
      if (usuario.revendedor) {
        throw new ErrorApp(409, 'SOLICITUD_EXISTENTE', 'Esta cuenta ya tiene su ficha.');
      }
      await this.exigirNivelActivo(tx, e.nivelId);
      const datos = {
        nombreComercial: e.nombreComercial,
        telefono: e.telefono ?? null,
        nivelId: e.nivelId,
        limiteDiarioCompras: e.limiteDiarioCompras ?? null,
      };
      const r = await tx.revendedor.create({
        data: {
          ...datos,
          usuarioId,
          estado: 'aprobado',
          revisadoPorId: auth.usuario.id,
          revisadoEn: new Date(),
        },
      });
      const propios = await pasarServiciosPropios(tx, r);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'revendedor.ficha_completada',
          entidad: 'revendedor',
          entidadId: r.id,
          despues: {
            ...datos,
            estado: 'aprobado',
            usuarioId,
            serviciosDeCliente: propios.suscripciones,
          },
          cliente,
        },
        tx,
      );
      return r.id;
    });
    return this.obtener(id);
  }

  rechazar(auth: ContextoAuth, id: string, motivo: string, cliente: InfoCliente) {
    return this.cambiarEstado(auth, id, cliente, {
      de: ['solicitud'],
      a: 'rechazado',
      motivo,
      accion: 'revendedor.rechazado',
      error: 'Solo se rechazan solicitudes pendientes.',
    });
  }

  suspender(auth: ContextoAuth, id: string, motivo: string, cliente: InfoCliente) {
    return this.cambiarEstado(auth, id, cliente, {
      de: ['aprobado'],
      a: 'suspendido',
      motivo,
      accion: 'revendedor.suspendido',
      error: 'Solo se suspenden revendedores aprobados.',
    });
  }

  reactivar(auth: ContextoAuth, id: string, motivo: string, cliente: InfoCliente) {
    return this.cambiarEstado(auth, id, cliente, {
      de: ['suspendido'],
      a: 'aprobado',
      motivo,
      accion: 'revendedor.reactivado',
      error: 'Solo se reactivan revendedores suspendidos.',
    });
  }

  /** Cambia el nivel (y con él los precios) o el límite diario de compras. */
  async actualizar(
    auth: ContextoAuth,
    id: string,
    e: ActualizarRevendedorEntrada,
    cliente: InfoCliente,
  ): Promise<RevendedorDetalle> {
    await this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, id);
      if (r.estado !== 'aprobado' && r.estado !== 'suspendido') {
        throw transicionInvalida('Primero aprueba la solicitud.');
      }
      if (e.nivelId !== undefined && e.nivelId !== r.nivelId) {
        await this.exigirNivelActivo(tx, e.nivelId);
      }
      await tx.revendedor.update({
        where: { id },
        data: {
          ...(e.nivelId !== undefined ? { nivelId: e.nivelId } : {}),
          ...(e.limiteDiarioCompras !== undefined
            ? { limiteDiarioCompras: e.limiteDiarioCompras }
            : {}),
        },
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'revendedor.actualizado',
          entidad: 'revendedor',
          entidadId: id,
          antes: { nivelId: r.nivelId, limiteDiarioCompras: r.limiteDiarioCompras },
          despues: e as Prisma.InputJsonObject,
          cliente,
        },
        tx,
      );
    });
    return this.obtener(id);
  }

  private async cambiarEstado(
    auth: ContextoAuth,
    id: string,
    cliente: InfoCliente,
    t: {
      de: EstadoRevendedor[];
      a: EstadoRevendedor;
      motivo: string;
      accion: string;
      error: string;
    },
  ): Promise<RevendedorDetalle> {
    await this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, id);
      if (!t.de.includes(r.estado)) throw transicionInvalida(t.error);
      await tx.revendedor.update({
        where: { id },
        data: {
          estado: t.a,
          // Al reactivar se borra el motivo de la suspensión (queda en la auditoría).
          motivoEstado: t.a === 'aprobado' ? null : t.motivo,
          revisadoPorId: auth.usuario.id,
          revisadoEn: new Date(),
        },
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: t.accion,
          entidad: 'revendedor',
          entidadId: id,
          antes: { estado: r.estado },
          despues: { estado: t.a, motivo: t.motivo },
          cliente,
        },
        tx,
      );
    });
    return this.obtener(id);
  }

  private async exigirNivelActivo(tx: Tx, nivelId: string) {
    const nivel = await tx.nivelRevendedor.findUnique({ where: { id: nivelId } });
    if (!nivel || !nivel.activo) {
      throw new ErrorApp(400, 'DATOS_INVALIDOS', 'Elige un nivel activo.', {
        nivelId: ['Elige un nivel activo.'],
      });
    }
  }
}
