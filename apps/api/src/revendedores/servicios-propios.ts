import type { Prisma } from '@nv/db';
import type { Tx } from './libro-mayor.js';

/**
 * Servicios que el revendedor tenía como cliente (su propia ficha, la de la cuenta con
 * la que entra) y que aún no son de su cartera. Si se registró como cliente y después le
 * cambiaron el rol, sin esto no salen en su panel ni en su ficha de revendedor.
 */
export const serviciosPropiosSueltos = (
  revendedorId: string,
  usuarioId: string,
): Prisma.SuscripcionWhereInput => ({
  revendedorId: null,
  estado: { not: 'cancelada' },
  cliente: {
    usuarioId,
    OR: [{ revendedorId: null }, { revendedorId }],
  },
});

/**
 * Pasa a la cartera del revendedor su propia ficha de cliente y le pone el revendedor a
 * sus suscripciones sin revendedor: así las ve en su panel y las renueva con su saldo.
 * No toca una ficha que ya es de otro revendedor ni borra ni cambia otros datos.
 */
export async function pasarServiciosPropios(
  tx: Tx,
  r: { id: string; usuarioId: string },
): Promise<{ clienteId: string | null; suscripciones: number }> {
  const propio = await tx.cliente.findUnique({
    where: { usuarioId: r.usuarioId },
    select: { id: true, revendedorId: true },
  });
  if (!propio || (propio.revendedorId && propio.revendedorId !== r.id)) {
    return { clienteId: null, suscripciones: 0 };
  }
  if (propio.revendedorId === null) {
    await tx.cliente.update({ where: { id: propio.id }, data: { revendedorId: r.id } });
  }
  const { count } = await tx.suscripcion.updateMany({
    where: { clienteId: propio.id, revendedorId: null, estado: { not: 'cancelada' } },
    data: { revendedorId: r.id },
  });
  return { clienteId: propio.id, suscripciones: count };
}
