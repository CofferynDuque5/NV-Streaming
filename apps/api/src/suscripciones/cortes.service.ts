import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@nv/db';
import {
  REGLAS_COBRO,
  type VencimientosEquipo,
  type VencimientosCortes,
  type SuscripcionConLugar,
  type CortarSuscripcionEntrada,
  esCuentaIndividual,
  esTitular,
  TEXTOS_PLATAFORMA,
  unaPersonaEnTodos,
  etiquetaPerfil,
  tipoPlataforma,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { Cifrador } from '../comun/cripto.js';
import { AsignacionPerfilesService } from '../cuentas/asignacion-perfiles.service.js';
import { alcanceClientes } from '../comun/alcance.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import { inicioDiaCaracas, partesCaracas } from '../automatizaciones/horario.js';
import { solicitarRevocacion } from '../entregas/registro.js';
import { INCLUIR_SUSCRIPCION, suscripcionPublica } from './presentacion.js';
import { DIA_MS } from './suscripciones-comun.js';
import { SuscripcionesService } from './suscripciones.service.js';

/** Tope por grupo en Vencimientos (la lista completa está en Suscripciones). */
const MAX_VENCIMIENTOS = 300;

/**
 * Una cuenta con todos sus perfiles a nombre de la misma persona sale una sola
 * vez (la primera fila), marcada como cuenta completa y con las suscripciones
 * de sus perfiles que están en esta lista.
 */
function juntarCompletas(
  filas: SuscripcionConLugar[],
  deUnaPersona: Map<string, string[]>,
): SuscripcionConLugar[] {
  const grupos = new Map<string, SuscripcionConLugar[]>();
  for (const f of filas) {
    const id = f.lugar?.cuentaId;
    if (id && deUnaPersona.has(id)) grupos.set(id, [...(grupos.get(id) ?? []), f]);
  }
  const vistos = new Set<string>();
  const salida: SuscripcionConLugar[] = [];
  for (const f of filas) {
    const id = f.lugar?.cuentaId;
    const grupo = id ? grupos.get(id) : undefined;
    if (!f.lugar || !grupo || grupo.length < 2) {
      salida.push(f);
      continue;
    }
    if (vistos.has(id!)) continue;
    vistos.add(id!);
    salida.push({
      ...f,
      lugar: {
        ...f.lugar,
        etiqueta: 'Cuenta completa',
        completa: { suscripcionIds: grupo.map((x) => x.id), perfiles: grupo.length },
      },
    });
  }
  return salida;
}

/**
 * Vencimientos del equipo y cortes: quién vence, a quién ya se le cobró, cortar
 * al cliente en su cuenta y sacar del panel a quien ya no está.
 */
@Injectable()
export class CortesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AsignacionPerfilesService) private readonly asignacion: AsignacionPerfilesService,
    @Inject(SuscripcionesService) private readonly suscripciones: SuscripcionesService,
  ) {}

  /** Lo que vence hoy, mañana y esta semana, y lo vencido sin resolver (día de Caracas). */
  async vencimientos(auth: ContextoAuth, ahora = new Date()): Promise<VencimientosEquipo> {
    const cliente = alcanceClientes(auth);
    const dia = (n: number) => inicioDiaCaracas(ahora, n);
    const lista = (where: Prisma.SuscripcionWhereInput) =>
      this.prisma.suscripcion
        .findMany({
          where: { cliente, ...where },
          include: INCLUIR_SUSCRIPCION,
          orderBy: [{ venceEn: 'asc' }, { id: 'asc' }],
          take: MAX_VENCIMIENTOS,
        })
        .then((filas) => filas.map((s) => suscripcionPublica(s, this.cifrador)));
    const activas = (desde: Date, hasta: Date) =>
      lista({ estado: { in: ['activa', 'en_gracia'] }, venceEn: { gte: desde, lt: hasta } });
    const [vencidas, hoy, manana, semana] = await Promise.all([
      lista({
        OR: [
          { estado: { in: ['en_gracia', 'suspendida'] }, venceEn: { lt: dia(0) } },
          { estado: 'vencida', venceEn: { gte: new Date(ahora.getTime() - 30 * DIA_MS) } },
        ],
      }),
      activas(dia(0), dia(1)),
      activas(dia(1), dia(2)),
      activas(dia(2), dia(8)),
    ]);
    return { vencidas, hoy, manana, semana };
  }

  /**
   * Cobros → Vencimientos y Cortes, con las reglas del Gestor (día de Caracas):
   * - Vencimientos: vencen hoy y mañana. Los de hoy se quedan aquí hasta la
   *   hora de corte (22:00) y después pasan a Cortes.
   * - Cortes: ya vencidos (o que vencen hoy, pasada la hora de corte) que
   *   todavía ocupan un perfil o cupo. Al cortarlos el lugar queda libre y
   *   salen de la lista; si renuevan, su fecha avanza y también salen.
   */
  async vencimientosCortes(
    auth: ContextoAuth,
    ahora = new Date(),
    /** De quién: por defecto, el alcance del usuario (un revendedor pasa su cartera). */
    cliente: Prisma.ClienteWhereInput = alcanceClientes(auth),
  ): Promise<VencimientosCortes> {
    const dia = (n: number) => inicioDiaCaracas(ahora, n);
    const pasoHoraCorte = partesCaracas(ahora).hora >= REGLAS_COBRO.horaCorte;
    const limiteCortes = pasoHoraCorte ? dia(1) : dia(0);
    const incluir = {
      ...INCLUIR_SUSCRIPCION,
      // Para «Cobrar» por WhatsApp o Telegram desde la fila.
      cliente: {
        select: {
          id: true,
          nombre: true,
          contactos: {
            where: { tipo: { in: ['whatsapp', 'telefono', 'telegram'] } },
            select: { tipo: true, valor: true },
            orderBy: { creadoEn: 'asc' },
          },
        },
      },
      perfilCuenta: {
        select: {
          id: true,
          numero: true,
          nombre: true,
          cuenta: {
            select: {
              id: true,
              pista: true,
              modo: true,
              _count: { select: { perfiles: true } },
              perfiles: {
                where: {
                  estado: 'asignado',
                  // Los que siguen al día (no los vencidos que esperan corte).
                  suscripcion: { estado: { in: ['activa', 'en_gracia'] }, venceEn: { gte: ahora } },
                },
                select: { id: true },
              },
            },
          },
        },
      },
    } satisfies Prisma.SuscripcionInclude;
    const lista = (where: Prisma.SuscripcionWhereInput) =>
      this.prisma.suscripcion.findMany({
        where: { cliente, ...where },
        include: incluir,
        orderBy: [{ venceEn: 'asc' }, { id: 'asc' }],
        take: MAX_VENCIMIENTOS,
      });
    type Fila = Awaited<ReturnType<typeof lista>>[number];
    const [vencimientos, cortes] = await Promise.all([
      lista({
        estado: { in: ['activa', 'en_gracia'] },
        venceEn: { gte: pasoHoraCorte ? dia(1) : dia(0), lt: dia(2) },
      }),
      lista({
        estado: { in: ['activa', 'en_gracia', 'suspendida', 'vencida'] },
        venceEn: { lt: limiteCortes },
        perfilCuenta: { isNot: null },
      }),
    ]);
    // Quién cobró: el nombre del usuario y, si es revendedor, su nombre comercial.
    const idsCobro = [
      ...new Set(
        [...vencimientos, ...cortes].flatMap((f) => (f.cobradoPorId ? [f.cobradoPorId] : [])),
      ),
    ];
    const nombres = new Map(
      idsCobro.length
        ? (
            await this.prisma.usuario.findMany({
              where: { id: { in: idsCobro } },
              select: { id: true, nombre: true, revendedor: { select: { nombreComercial: true } } },
            })
          ).map((u) => [
            u.id,
            { nombre: u.nombre, revendedor: u.revendedor?.nombreComercial ?? null },
          ])
        : [],
    );
    /**
     * «Cobrado» vale solo el mismo día (hora de Venezuela): al día siguiente se
     * desmarca y vuelve a salir «Cobrar» para escribirle otra vez.
     */
    const cobroDe = (f: Fila) =>
      f.cobradoEn && f.cobradoEn.getTime() >= dia(0).getTime()
        ? {
            en: f.cobradoEn.toISOString(),
            por: f.cobradoPorId ? (nombres.get(f.cobradoPorId)?.nombre ?? null) : null,
            revendedor: f.cobradoPorId ? (nombres.get(f.cobradoPorId)?.revendedor ?? null) : null,
          }
        : null;
    const conLugar = (f: Fila): SuscripcionConLugar => {
      const p = f.perfilCuenta;
      const tipo = tipoPlataforma(f.plan.servicio.nombre);
      const diasVencida = f.venceEn
        ? Math.round((dia(0).getTime() - inicioDiaCaracas(f.venceEn).getTime()) / DIA_MS)
        : 0;
      const { contactos, ...cliente } = f.cliente;
      const de = (...tipos: string[]) =>
        contactos.find((c) => tipos.includes(c.tipo))?.valor ?? null;
      return {
        ...suscripcionPublica({ ...f, cliente }, this.cifrador),
        diasVencida,
        contacto: { whatsapp: de('whatsapp', 'telefono'), telegram: de('telegram') },
        contactos: contactos.map((c) => ({
          tipo: c.tipo === 'telegram' ? ('telegram' as const) : ('whatsapp' as const),
          valor: c.valor,
        })),
        cobro: cobroDe(f),
        lugar: p
          ? {
              cuentaId: p.cuenta.id,
              perfilId: p.id,
              numero: p.numero,
              etiqueta: etiquetaPerfil(tipo, p.numero, p.nombre),
              nombre: p.nombre,
              tipo,
              individual: esCuentaIndividual(p.cuenta.modo, p.cuenta._count.perfiles),
              pistaCuenta: p.cuenta.pista,
              otrosActivos: p.cuenta.perfiles.filter((x) => x.id !== p.id).length,
            }
          : null,
      };
    };
    const deUnaPersona = await this.cuentasDeUnaPersona(
      [...vencimientos, ...cortes].flatMap((f) =>
        f.perfilCuenta &&
        !esCuentaIndividual(f.perfilCuenta.cuenta.modo, f.perfilCuenta.cuenta._count.perfiles)
          ? [f.perfilCuenta.cuenta.id]
          : [],
      ),
    );
    return {
      horaCorte: REGLAS_COBRO.horaCorte,
      pasoHoraCorte,
      vencimientos: juntarCompletas(vencimientos.map(conLugar), deUnaPersona),
      // Los más recientes primero, como en el Gestor (lo de hoy arriba).
      cortes: juntarCompletas(cortes.map(conLugar).reverse(), deUnaPersona),
    };
  }

  /**
   * Cuentas (de las dadas) con todos sus perfiles ocupados por la misma persona,
   * con los ids de los clientes que la ocupan (pueden ser fichas distintas con el
   * mismo nombre, como las que trajo el Gestor).
   */
  private async cuentasDeUnaPersona(
    ids: string[],
    db: Prisma.TransactionClient | PrismaClient = this.prisma,
  ): Promise<Map<string, string[]>> {
    const unicas = [...new Set(ids)];
    if (unicas.length === 0) return new Map();
    const perfiles = await db.perfilCuenta.findMany({
      where: { cuentaId: { in: unicas } },
      select: {
        cuentaId: true,
        estado: true,
        suscripcion: { select: { clienteId: true, cliente: { select: { nombre: true } } } },
      },
    });
    const porCuenta = new Map<string, typeof perfiles>();
    for (const x of perfiles) porCuenta.set(x.cuentaId, [...(porCuenta.get(x.cuentaId) ?? []), x]);
    const r = new Map<string, string[]>();
    for (const [id, lista] of porCuenta) {
      const nombre = unaPersonaEnTodos(
        lista.map((x) => ({
          asignado: x.estado === 'asignado',
          nombre: x.suscripcion?.cliente.nombre,
        })),
      );
      if (nombre)
        r.set(id, [
          ...new Set(lista.flatMap((x) => (x.suscripcion ? [x.suscripcion.clienteId] : []))),
        ]);
    }
    return r;
  }

  /**
   * Marca que se le cobró a mano (WhatsApp o Telegram) desde Vencimientos o
   * Cortes. Se puede volver a cobrar: queda la fecha del último cobro.
   */
  async marcarCobrado(
    auth: ContextoAuth,
    id: string,
    canal: 'whatsapp' | 'telegram' | 'copiado',
    cliente: InfoCliente,
    ahora = new Date(),
    /** De quién puede ser: por defecto, el alcance del usuario (un revendedor pasa su cartera). */
    deCliente: Prisma.ClienteWhereInput = alcanceClientes(auth),
  ): Promise<{ cobradoEn: string }> {
    const s = await this.prisma.suscripcion.findFirst({
      where: { id, cliente: deCliente },
      select: { id: true, cobradoEn: true },
    });
    if (!s) throw Errores.noEncontrado('La suscripción');
    await this.prisma.suscripcion.update({
      where: { id },
      data: { cobradoEn: ahora, cobradoPorId: auth.usuario.id },
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'suscripcion.cobrada',
      entidad: 'suscripcion',
      entidadId: id,
      antes: { cobradoEn: s.cobradoEn?.toISOString() ?? null },
      despues: { cobradoEn: ahora.toISOString(), canal },
      cliente,
    });
    return { cobradoEn: ahora.toISOString() };
  }

  /**
   * Cortar a un cliente que no renovó (Cobros → Cortes), como en el Gestor:
   * - Su perfil o cupo queda libre; con clave nueva, la cuenta la guarda (y
   *   todos los que siguen en ella la ven al momento en «Mis accesos»); con
   *   PIN nuevo, el perfil. Todo cifrado.
   * - En un plan familiar, el cupo del miembro conserva su correo para
   *   volver a alquilarlo y la clave nueva es la del miembro.
   * - Si el mismo cliente tiene otros perfiles vencidos en esa cuenta, se
   *   cortan también (cortar uno = cortar todos, como en el Gestor).
   * - Las suscripciones pasan a suspendidas, con evento y auditoría. No se
   *   borra nada: si paga, se renueva y se le asigna un lugar otra vez.
   */
  async cortar(
    auth: ContextoAuth,
    id: string,
    e: CortarSuscripcionEntrada,
    cliente: InfoCliente,
    ahora = new Date(),
    /** El corte automático revisa a cada uno por separado: no arrastra a los demás de la cuenta. */
    soloEste = false,
  ): Promise<{ cortadas: number }> {
    const manana = inicioDiaCaracas(ahora, 1);
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.suscripcion.findFirst({
        where: { id, cliente: alcanceClientes(auth) },
        select: {
          id: true,
          venceEn: true,
          clienteId: true,
          plan: { select: { servicio: { select: { nombre: true } } } },
          perfilCuenta: {
            select: { id: true, numero: true, cuentaId: true, cuenta: { select: { modo: true } } },
          },
        },
      });
      if (!s) throw Errores.noEncontrado('La suscripción');
      const p = s.perfilCuenta;
      if (!p) {
        throw new ErrorApp(409, 'SIN_LUGAR', 'Este cliente ya no ocupa ningún perfil ni cupo.');
      }
      // Antes de tiempo solo con motivo: el cliente lo ve como «Suspendida: <motivo>».
      const anticipado = !s.venceEn || s.venceEn >= manana;
      if (anticipado && !e.motivo) {
        throw new ErrorApp(
          400,
          'MOTIVO_REQUERIDO',
          'Este cliente todavía no vence: escribe el motivo del corte.',
          { motivo: ['Escribe por qué lo cortas antes de tiempo.'] },
        );
      }
      const tipo = tipoPlataforma(s.plan.servicio.nombre);
      if (!TEXTOS_PLATAFORMA[tipo].usaPin && e.nuevoPin) {
        throw new ErrorApp(400, 'SIN_PIN', 'Esta plataforma no usa PIN.');
      }
      // El lugar elegido y los otros vencidos del mismo cliente en la misma cuenta.
      // Si toda la cuenta es de la misma persona (aunque sean fichas distintas con
      // el mismo nombre), se corta como cuenta completa.
      const mismaPersona = (await this.cuentasDeUnaPersona([p.cuentaId], tx)).get(p.cuentaId) ?? [];
      const hermanos = await tx.perfilCuenta.findMany({
        where: {
          cuentaId: p.cuentaId,
          estado: 'asignado',
          id: { not: p.id },
          suscripcion: {
            clienteId: { in: [...new Set([s.clienteId, ...mismaPersona])] },
            venceEn: { lt: manana },
            estado: { in: ['activa', 'en_gracia', 'suspendida', 'vencida'] },
          },
        },
        orderBy: { numero: 'asc' },
        select: { id: true, numero: true },
      });
      // Un corte anticipado es solo de este lugar; el de vencidos lleva a sus hermanos.
      const lugares = [{ id: p.id, numero: p.numero }, ...(anticipado || soloEste ? [] : hermanos)];
      const motivo = e.motivo ?? 'Cortado desde Cobros: no renovó';
      for (const [n, l] of lugares.entries()) {
        const miembro =
          tipo === 'familiar' && p.cuenta.modo !== 'completa' && !esTitular(tipo, l.numero);
        const actual = await tx.perfilCuenta.findUniqueOrThrow({
          where: { id: l.id },
          select: { suscripcion: { select: { id: true, estado: true } } },
        });
        const sus = actual.suscripcion;
        // La clave de la cuenta se cambia una sola vez; la de un miembro, en su cupo.
        const datos = {
          ...(e.nuevoPin ? { nuevoPin: e.nuevoPin } : {}),
          ...(e.nuevaClave && (miembro || n === 0) ? { nuevaClave: e.nuevaClave } : {}),
        };
        await this.asignacion.liberarEn(tx, auth, p.cuentaId, l.id, datos, cliente, miembro);
        if (!sus) continue;
        const suspender = sus.estado === 'activa' || sus.estado === 'en_gracia';
        if (suspender || e.motivo) {
          await tx.suscripcion.update({
            where: { id: sus.id },
            data: {
              ...(suspender ? { estado: 'suspendida' as const } : {}),
              ...(e.motivo ? { motivoSuspension: e.motivo } : {}),
            },
          });
        }
        await this.suscripciones.evento(tx, sus.id, 'suspension', auth.usuario.id, motivo, {
          de: sus.estado,
          a: suspender ? 'suspendida' : sus.estado,
          corte: true,
          ...(anticipado ? { anticipado: true } : {}),
          claveNueva: Boolean(datos.nuevaClave),
          pinNuevo: Boolean(datos.nuevoPin),
        });
        await this.auditoria.registrar(
          {
            actorId: auth.usuario.id,
            accion: 'suscripcion.cortada',
            entidad: 'suscripcion',
            entidadId: sus.id,
            antes: { estado: sus.estado, perfilId: l.id },
            // Solo qué cambió: nunca la clave ni el PIN.
            despues: {
              estado: suspender ? 'suspendida' : sus.estado,
              ...(e.motivo ? { motivo: e.motivo } : {}),
              claveNueva: Boolean(datos.nuevaClave),
              pinNuevo: Boolean(datos.nuevoPin),
              ...(n > 0 ? { junto: s.id } : {}),
            },
            cliente,
          },
          tx,
        );
      }
      return { cortadas: lugares.length };
    });
  }

  /**
   * Eliminar a un cliente de su lugar, como «Eliminar» del Gestor: a diferencia
   * de cortar, se borra también el correo y la clave propios del miembro (plan
   * familiar) y la suscripción se cancela (sus facturas abiertas se anulan).
   * El cliente y su historial se conservan. Se puede hacer aunque no haya
   * vencido: el panel pide confirmarlo.
   */
  async eliminarDelLugar(
    auth: ContextoAuth,
    id: string,
    e: CortarSuscripcionEntrada,
    cliente: InfoCliente,
  ): Promise<{ eliminada: true; miembroBorrado: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.suscripcion.findFirst({
        where: { id, cliente: alcanceClientes(auth) },
        select: {
          id: true,
          estado: true,
          plan: { select: { servicio: { select: { nombre: true } } } },
          perfilCuenta: {
            select: {
              id: true,
              numero: true,
              cuentaId: true,
              usuarioMiembroCifrado: true,
              cuenta: { select: { modo: true } },
            },
          },
        },
      });
      if (!s) throw Errores.noEncontrado('La suscripción');
      const p = s.perfilCuenta;
      if (!p) {
        throw new ErrorApp(409, 'SIN_LUGAR', 'Este cliente ya no ocupa ningún perfil ni cupo.');
      }
      const tipo = tipoPlataforma(s.plan.servicio.nombre);
      if (!TEXTOS_PLATAFORMA[tipo].usaPin && e.nuevoPin) {
        throw new ErrorApp(400, 'SIN_PIN', 'Esta plataforma no usa PIN.');
      }
      const miembro =
        tipo === 'familiar' && p.cuenta.modo !== 'completa' && !esTitular(tipo, p.numero);
      // La clave del miembro se borra con él: la nueva solo aplica a la cuenta.
      const datos = {
        ...(e.nuevoPin ? { nuevoPin: e.nuevoPin } : {}),
        ...(e.nuevaClave && !miembro ? { nuevaClave: e.nuevaClave } : {}),
      };
      await this.asignacion.liberarEn(tx, auth, p.cuentaId, p.id, datos, cliente, false);
      const motivo = 'Eliminado de su lugar';
      const cancelar = s.estado !== 'cancelada' && s.estado !== 'vencida';
      if (cancelar) {
        await this.suscripciones.anularFacturasAbiertas(tx, s.id, motivo, auth.usuario.id);
        await tx.suscripcion.update({
          where: { id: s.id },
          data: { estado: 'cancelada', canceladaEn: new Date(), cancelarAlVencer: false },
        });
        await solicitarRevocacion(tx, s.id, motivo);
      }
      await this.suscripciones.evento(tx, s.id, 'cancelacion', auth.usuario.id, motivo, {
        de: s.estado,
        a: cancelar ? 'cancelada' : s.estado,
        eliminado: true,
        miembroBorrado: miembro && Boolean(p.usuarioMiembroCifrado),
        claveNueva: Boolean(datos.nuevaClave),
        pinNuevo: Boolean(datos.nuevoPin),
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'suscripcion.eliminada_del_lugar',
          entidad: 'suscripcion',
          entidadId: s.id,
          antes: { estado: s.estado, perfilId: p.id },
          // Solo qué cambió: nunca correos, claves ni PIN.
          despues: {
            estado: cancelar ? 'cancelada' : s.estado,
            miembroBorrado: miembro && Boolean(p.usuarioMiembroCifrado),
            claveNueva: Boolean(datos.nuevaClave),
            pinNuevo: Boolean(datos.nuevoPin),
          },
          cliente,
        },
        tx,
      );
      return { eliminada: true, miembroBorrado: miembro && Boolean(p.usuarioMiembroCifrado) };
    });
  }
}
