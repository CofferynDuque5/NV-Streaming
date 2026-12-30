import { z } from 'zod';
import { reportarErrorWeb, reporteActivo } from '@/lib/reporte-servidor';

const MAXIMO_BYTES = 10_000;
const esquema = z.object({
  nombre: z.string().max(60),
  mensaje: z.string().max(1000),
  pila: z.string().max(6000).optional(),
  ruta: z.string().max(300),
});

/** Errores del navegador (ver lib/reporte-navegador.ts). Sin SENTRY_DSN, no existe. */
export async function POST(peticion: Request) {
  if (!reporteActivo()) return new Response(null, { status: 404 });
  // Solo desde la propia web: el navegador pone esta cabecera y una página no puede cambiarla.
  if (peticion.headers.get('sec-fetch-site') !== 'same-origin') {
    return new Response(null, { status: 403 });
  }
  if (Number(peticion.headers.get('content-length') ?? Infinity) > MAXIMO_BYTES) {
    return new Response(null, { status: 413 });
  }
  const r = esquema.safeParse(await peticion.json().catch(() => null));
  if (!r.success) return new Response(null, { status: 400 });
  const { ruta, ...error } = r.data;
  await reportarErrorWeb(error, { parte: 'navegador', ruta });
  return new Response(null, { status: 204 });
}
