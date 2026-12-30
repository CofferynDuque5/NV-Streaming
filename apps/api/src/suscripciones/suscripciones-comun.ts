import type { Prisma } from '@nv/db';
import type { SuscripcionPublica } from '@nv/shared';
import { ErrorApp } from '../comun/errores.js';
import { sumarDuracion } from '../dinero/dinero.js';

export type Tx = Prisma.TransactionClient;

export const DIA_MS = 24 * 3600_000;

export const transicionInvalida = (mensaje: string) =>
  new ErrorApp(409, 'TRANSICION_NO_PERMITIDA', mensaje);

export interface ResultadoAlta {
  suscripcion: SuscripcionPublica;
  factura: { id: string; numero: string; estado: string };
}

/**
 * Desde qué fecha corre el período nuevo. Quien renueva tarde paga desde el día
 * en que venció (vencía el 22 y paga el 23: queda al 22 del mes siguiente).
 * «Desde hoy» lo elige el equipo a mano cuando el cliente perdió días (caída).
 * Si ni con el período pagado llega a hoy (lleva más de un período vencido),
 * corre desde hoy para no dejarlo vencido recién pagado.
 */
export function baseRenovacion(
  venceEn: Date | null,
  cantidad: number,
  unidad: 'dia' | 'mes',
  ahora: Date,
  desdeHoy: boolean,
): Date {
  if (desdeHoy || !venceEn) return ahora;
  if (venceEn > ahora) return venceEn;
  return sumarDuracion(venceEn, cantidad, unidad) > ahora ? venceEn : ahora;
}
