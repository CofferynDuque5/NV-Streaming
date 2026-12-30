import type { Prisma, PrismaClient, Revendedor } from '@nv/db';
import type { ServicioRenovable } from '@nv/shared';
import { CERO, type Dec } from '../dinero/dinero.js';
import type { Cifrador } from '../comun/cripto.js';
import { INCLUIR_SUSCRIPCION, suscripcionPublica } from '../suscripciones/presentacion.js';
import type { Tx } from './libro-mayor.js';
import { planRevendible } from './niveles.service.js';

const DIA_MS = 24 * 3600_000;

/** Estados desde los que una compra de renovación suma un periodo. */
export const ESTADOS_RENOVABLES = ['activa', 'en_gracia', 'suspendida', 'vencida'] as const;

/** La suscripción con lo que hace falta para saber si se renueva (plan activo y factura abierta). */
export const INCLUIR_RENOVABLE = {
  ...INCLUIR_SUSCRIPCION,
  plan: { select: { ...INCLUIR_SUSCRIPCION.plan.select, activo: true } },
  // La cuenta del perfil: si todos sus perfiles están en la fila, es una cuenta completa.
  perfilCuenta: {
    select: { cuentaId: true, cuenta: { select: { _count: { select: { perfiles: true } } } } },
  },
} as const satisfies Prisma.SuscripcionInclude;

export type SuscripcionRenovable = Prisma.SuscripcionGetPayload<{
  include: typeof INCLUIR_RENOVABLE;
}>;

/**
 * Precio mayorista de cada plan que el nivel puede revender hoy. Sin nivel no
 * hay precios. Un precio por debajo del costo no se ofrece (la compra tampoco
 * lo acepta).
 */
export async function preciosDelNivel(
  tx: Tx | PrismaClient,
  nivelId: string | null,
): Promise<Map<string, Dec>> {
  if (!nivelId) return new Map();
  const filas = await tx.precioMayorista.findMany({
    where: { nivelId, plan: planRevendible },
    select: { planId: true, precioUsd: true, plan: { select: { costoUsd: true } } },
  });
  return new Map(
    filas
      .filter((f) => !f.plan.costoUsd || f.precioUsd.gte(f.plan.costoUsd))
      .map((f) => [f.planId, f.precioUsd]),
  );
}

/**
 * Si el revendedor puede renovar el servicio con su saldo y a qué precio, o
 * por qué no. Son las mismas reglas que comprueba la compra de renovación al
 * cobrar; aquí sirven para listar y para validar un lote antes de empezar.
 */
export function renovacionDe(
  s: SuscripcionRenovable,
  r: Pick<Revendedor, 'id' | 'nivelId'>,
  precios: Map<string, Dec>,
  cifrador: Cifrador,
): ServicioRenovable {
  const fila = (precio: Dec | null, motivo: string | null): ServicioRenovable => ({
    suscripcion: suscripcionPublica(s, cifrador),
    precioUsd: precio ? precio.toFixed(2) : null,
    noRenovable: motivo,
  });
  if (s.estado === 'pausada') {
    return fila(null, 'Está pausada: pide al equipo que la reanude.');
  }
  if (!(ESTADOS_RENOVABLES as readonly string[]).includes(s.estado)) return fila(null, null);
  if (s.revendedorId !== r.id) return fila(null, 'Lo gestiona tu cliente desde su cuenta.');
  if (s.cancelarAlVencer) return fila(null, 'Tiene una cancelación programada.');
  if (s.facturas.length > 0) return fila(null, 'Tiene una factura de NV pendiente.');
  if (!s.plan.renovable || !s.plan.activo) return fila(null, 'Este plan ya no se renueva.');
  if (!r.nivelId) return fila(null, 'Aún no tienes nivel asignado.');
  const precio = precios.get(s.planId);
  if (!precio) return fila(null, 'Sin precio mayorista para tu nivel.');
  return fila(precio, null);
}

/** Vencido, en gracia o suspendido: ya se pasó de la fecha. */
export const atrasado = (s: { estado: string }) => s.estado !== 'activa';

/** Atrasado o que vence en 7 días o menos. */
export function urgente(s: { estado: string; venceEn: Date | string | null }, ahora = new Date()) {
  if (atrasado(s)) return true;
  return s.venceEn !== null && new Date(s.venceEn).getTime() <= ahora.getTime() + 7 * DIA_MS;
}

/**
 * Servicios de la cartera que el revendedor activó y puede renovar ahora, del
 * que vence primero al último. Con `ids`, solo esos (para validar un lote).
 */
export async function serviciosRenovables(
  tx: Tx | PrismaClient,
  r: Pick<Revendedor, 'id' | 'nivelId'>,
  cifrador: Cifrador,
  ids?: string[],
): Promise<{ suscripcion: SuscripcionRenovable; servicio: ServicioRenovable }[]> {
  const [precios, filas] = await Promise.all([
    preciosDelNivel(tx, r.nivelId),
    tx.suscripcion.findMany({
      where: {
        cliente: { revendedorId: r.id },
        ...(ids
          ? { id: { in: ids } }
          : { revendedorId: r.id, estado: { in: [...ESTADOS_RENOVABLES] } }),
      },
      include: INCLUIR_RENOVABLE,
      orderBy: [{ venceEn: 'asc' }, { id: 'asc' }],
    }),
  ]);
  const vigentes = ids ? filas : await sinReemplazadas(tx, r.id, filas);
  return vigentes.map((s) => ({ suscripcion: s, servicio: renovacionDe(s, r, precios, cifrador) }));
}

/**
 * Quita las atrasadas (en gracia, suspendidas o vencidas) que ya se renovaron a mano
 * con otra suscripción: el mismo cliente tiene en el mismo servicio una activa que
 * vence después y que se creó cerca o después de ese vencimiento. Se emparejan una a una (una activa reemplaza a una atrasada), así un
 * cliente con 4 perfiles y 1 renovado sigue mostrando los otros 3. No cambia datos.
 */
async function sinReemplazadas(
  tx: Tx | PrismaClient,
  revendedorId: string,
  filas: SuscripcionRenovable[],
): Promise<SuscripcionRenovable[]> {
  const atrasadas = filas.filter((s) => atrasado(s) && s.venceEn);
  if (atrasadas.length === 0) return filas;
  const clave = (clienteId: string, slug: string) => `${clienteId}|${slug}`;
  // Activas del mismo cliente, tengan o no el revendedor puesto (las agregadas a mano).
  const activas = await tx.suscripcion.findMany({
    where: {
      clienteId: { in: [...new Set(atrasadas.map((s) => s.clienteId))] },
      cliente: { revendedorId },
      estado: 'activa',
      venceEn: { not: null },
    },
    select: {
      venceEn: true,
      creadoEn: true,
      clienteId: true,
      plan: { select: { servicio: { select: { slug: true } } } },
    },
    orderBy: { venceEn: 'desc' },
  });
  const pendientes = new Map<string, SuscripcionRenovable[]>();
  // De la que venció más tarde a la más vieja: cada activa reemplaza a la última anterior.
  for (const s of [...atrasadas].sort((a, b) => b.venceEn!.getTime() - a.venceEn!.getTime())) {
    const k = clave(s.clienteId, s.plan.servicio.slug);
    pendientes.set(k, [...(pendientes.get(k) ?? []), s]);
  }
  const reemplazadas = new Set<string>();
  for (const a of activas) {
    const lista = pendientes.get(clave(a.clienteId, a.plan.servicio.slug));
    // Solo cuenta si se creó cerca o después del vencimiento: es la renovación, no
    // otro perfil del mismo cliente que ya tenía activo.
    const i =
      lista?.findIndex(
        (s) => s.venceEn! < a.venceEn! && a.creadoEn.getTime() >= s.venceEn!.getTime() - 3 * DIA_MS,
      ) ?? -1;
    if (lista && i >= 0) {
      reemplazadas.add(lista[i]!.id);
      lista.splice(i, 1);
    }
  }
  return filas.filter((s) => !reemplazadas.has(s.id));
}

/**
 * Los perfiles del mismo cliente con el mismo plan, estado y día de vencimiento
 * (como una cuenta completa) salen en una sola fila con el precio sumado. El lote
 * los renueva todos juntos. Solo para mostrar: no cambia datos.
 */
export function juntarPerfiles<
  T extends { suscripcion: SuscripcionRenovable; servicio: ServicioRenovable },
>(filas: T[]): T[] {
  const grupos = new Map<string, T[]>();
  const clave = (s: SuscripcionRenovable) =>
    s.venceEn
      ? [s.clienteId, s.planId, s.estado, s.venceEn.toISOString().slice(0, 10)].join('|')
      : s.id;
  for (const f of filas) {
    const k = clave(f.suscripcion);
    grupos.set(k, [...(grupos.get(k) ?? []), f]);
  }
  const vistos = new Set<string>();
  const salida: T[] = [];
  for (const f of filas) {
    const k = clave(f.suscripcion);
    const grupo = grupos.get(k)!;
    // Solo se juntan si todos se pueden renovar (o ninguno) para no mezclar motivos.
    if (
      grupo.length < 2 ||
      grupo.some((x) => (x.servicio.precioUsd === null) !== (f.servicio.precioUsd === null))
    ) {
      salida.push(f);
      continue;
    }
    if (vistos.has(k)) continue;
    vistos.add(k);
    const cuentas = new Set(grupo.map((x) => x.suscripcion.perfilCuenta?.cuentaId ?? null));
    const [cuenta] = cuentas;
    const completa =
      cuentas.size === 1 &&
      cuenta !== null &&
      f.suscripcion.perfilCuenta?.cuenta._count.perfiles === grupo.length;
    const precio = f.servicio.precioUsd
      ? grupo.reduce((t, x) => t.add(x.servicio.precioUsd!), CERO).toFixed(2)
      : null;
    salida.push({
      ...f,
      servicio: {
        ...f.servicio,
        precioUsd: precio,
        grupo: {
          suscripcionIds: grupo.map((x) => x.suscripcion.id),
          perfiles: grupo.length,
          completa,
        },
      },
    });
  }
  return salida;
}
