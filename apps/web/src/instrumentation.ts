import type { Instrumentation } from 'next';

/** Errores al generar páginas en el servidor. Sin SENTRY_DSN no hace nada. */
export const onRequestError: Instrumentation.onRequestError = async (e, peticion) => {
  if (!process.env.SENTRY_DSN) return;
  const { reportarErrorWeb } = await import('@/lib/reporte-servidor');
  const error = e instanceof Error ? e : new Error('Error sin tipo');
  await reportarErrorWeb(
    { nombre: error.name, mensaje: error.message, pila: error.stack },
    { parte: 'web', ruta: peticion.path },
  );
};
