import 'server-only';
import { type ContextoReporte, crearSobre, crearTope, type ErrorReportable } from '@nv/shared';

const hayCupo = crearTope(20);

/** El navegador solo avisa de sus errores si el servidor tiene dónde reportarlos. */
export const reporteActivo = () => Boolean(process.env.SENTRY_DSN);

/** Envía un error a Sentry o GlitchTip si hay SENTRY_DSN. Nunca falla. */
export async function reportarErrorWeb(
  error: ErrorReportable,
  contexto: Omit<ContextoReporte, 'entorno'>,
): Promise<void> {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn || !hayCupo(Date.now())) return;
  const sobre = crearSobre(
    dsn,
    error,
    { ...contexto, entorno: process.env.NODE_ENV },
    crypto.randomUUID(),
    new Date(),
  );
  if (!sobre) return;
  try {
    await fetch(sobre.url, {
      method: 'POST',
      headers: sobre.cabeceras,
      body: sobre.cuerpo,
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Un fallo del servicio de errores no debe afectar a la página.
  }
}
