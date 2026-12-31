import type { Prisma } from '@nv/db';
import type { NombrePlantilla } from '../correo/plantillas.js';

export const contextoSalidaWhatsApp = (id: string) => `salida-whatsapp:${id}`;

/** Avisos de cobro: dejan de tener sentido en cuanto el cliente paga. */
export const PLANTILLAS_DE_COBRO: readonly NombrePlantilla[] = [
  'recordatorioVencimiento',
  'facturaRenovacion',
  'venceHoy',
  'avisoGracia',
  'avisoSuspension',
];

/** Lo que un cliente espera al momento sale antes que un recordatorio. */
const PRIORIDADES: Partial<Record<NombrePlantilla, number>> = {
  avisoPrueba: 1,
  datosAccesoActualizados: 1,
  renovacionConfirmada: 2,
  avisoRecuperacion: 2,
  venceHoy: 3,
  creditoCortado: 2,
  creditoPagado: 2,
  creditoPorVencer: 3,
};
export const prioridadDe = (p: NombrePlantilla): number => PRIORIDADES[p] ?? 5;

/**
 * El cliente pagó: se descartan sus avisos de cobro que todavía esperan turno, en
 * la misma transacción que la renovación. Los que ya salieron no se tocan.
 */
export async function descartarAvisosDeCobro(
  tx: Prisma.TransactionClient,
  suscripcionId: string,
): Promise<void> {
  await descartar(tx, { suscripcionId, plantilla: { in: [...PLANTILLAS_DE_COBRO] } });
}

/** Lo mismo para los avisos de algo que no es una suscripción (p. ej. un crédito ya pagado). */
export const descartarAvisosDeEntidad = (
  tx: Prisma.TransactionClient,
  entidad: string,
  entidadId: string,
): Promise<void> => descartar(tx, { notificacion: { entidad, entidadId } });

async function descartar(
  tx: Prisma.TransactionClient,
  cuales: Prisma.SalidaWhatsAppWhereInput,
): Promise<void> {
  const filas = await tx.salidaWhatsApp.findMany({
    where: { ...cuales, estado: 'pendiente' },
    select: { id: true, notificacionId: true },
  });
  for (const f of filas) {
    // Si el envío la tomó entretanto, ya no está pendiente y se deja como está.
    const { count } = await tx.salidaWhatsApp.updateMany({
      where: { id: f.id, estado: 'pendiente' },
      data: { estado: 'cancelada', cuerpoCifrado: null, error: 'Pagó antes de que saliera.' },
    });
    if (count === 0) continue;
    await tx.notificacion.update({
      where: { id: f.notificacionId },
      data: { estado: 'omitida', motivo: 'Pagó antes de que saliera el aviso.' },
    });
  }
}
