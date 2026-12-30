import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { crearSobre, crearTope } from '@nv/shared';
import type { Entorno } from '../config/entorno.js';

const TIEMPO_LIMITE_MS = 5_000;
const REPORTES_POR_MINUTO = 20;

let ajustes: { dsn: string; parte: string; entorno: string } | null = null;
let hayCupo = crearTope(REPORTES_POR_MINUTO);

/**
 * Activa el reporte de errores a Sentry o GlitchTip si hay SENTRY_DSN; sin él no hace nada.
 * También avisa de los errores que tumban el proceso, sin cambiar que lo tumben.
 */
export function iniciarReporte(
  entorno: Pick<Entorno, 'SENTRY_DSN' | 'NODE_ENV'>,
  parte: 'api' | 'trabajador',
): void {
  hayCupo = crearTope(REPORTES_POR_MINUTO);
  ajustes = entorno.SENTRY_DSN
    ? { dsn: entorno.SENTRY_DSN, parte, entorno: entorno.NODE_ENV }
    : null;
  if (!ajustes) return;
  process.on('uncaughtExceptionMonitor', (e) => void reportarError(e));
  new Logger('Reporte').log('Reporte de errores activo (SENTRY_DSN).');
}

/** Envía un error inesperado. Nunca falla ni hace esperar a quien lo llama. */
export async function reportarError(
  e: unknown,
  contexto: { ruta?: string; idPeticion?: string } = {},
): Promise<void> {
  if (!ajustes || !hayCupo(Date.now())) return;
  const error = e instanceof Error ? e : new Error('Error sin tipo');
  // Los mensajes de Prisma repiten los datos de la consulta: basta con su código.
  const codigo = 'code' in error && typeof error.code === 'string' ? error.code : '';
  const mensaje = error.name.startsWith('Prisma') ? codigo : error.message;
  const sobre = crearSobre(
    ajustes.dsn,
    { nombre: error.name, mensaje, pila: error.stack },
    { ...contexto, parte: ajustes.parte, entorno: ajustes.entorno },
    randomUUID(),
    new Date(),
  );
  if (!sobre) return;
  try {
    await fetch(sobre.url, {
      method: 'POST',
      headers: sobre.cabeceras,
      body: sobre.cuerpo,
      signal: AbortSignal.timeout(TIEMPO_LIMITE_MS),
    });
  } catch {
    // El registro del servidor ya tiene el error completo.
  }
}
