import {
  COOKIE_MONEDA,
  ipVisitante,
  paisDeCabeceras,
  paisValido,
  resolverUbicacion,
  type Ubicacion,
} from '@nv/shared';
import { cookies, headers } from 'next/headers';
import { cache } from 'react';

const API = process.env.API_URL_INTERNA ?? 'http://localhost:4000';

/** País de las IP ya consultadas (la misma persona navega varias páginas seguidas). */
const recordados = new Map<string, string | null>();
const MAX_RECORDADOS = 5000;

/**
 * País de la IP según la base local de la API (sin servicios externos). Si la API tarda
 * o falla no se recuerda nada y se sigue sin país: la página sale en USD.
 */
async function paisPorIp(ip: string): Promise<string | null> {
  const recordado = recordados.get(ip);
  if (recordado !== undefined) return recordado;
  try {
    const r = await fetch(`${API}/api/v1/ubicacion/pais`, {
      headers: { 'x-real-ip': ip },
      cache: 'no-store',
      signal: AbortSignal.timeout(800),
    });
    if (!r.ok) return null;
    const pais = paisValido(((await r.json()) as { pais: unknown }).pais);
    if (recordados.size >= MAX_RECORDADOS) recordados.clear();
    recordados.set(ip, pais);
    return pais;
  } catch {
    return null;
  }
}

/**
 * País de la conexión y moneda sugerida: la elegida en el selector (cookie), la del país
 * que indica la CDN o, sin esa cabecera, la del país de la IP. Solo se usa el país,
 * nunca la ubicación exacta. Para mostrar precios se usa `monedaTienda`.
 */
export const ubicacionVisitante = cache(async (): Promise<Ubicacion> => {
  const [cabeceras, almacen] = await Promise.all([headers(), cookies()]);
  const base = resolverUbicacion(paisDeCabeceras(cabeceras), almacen.get(COOKIE_MONEDA)?.value);
  if (base.origen !== 'predeterminada') return base;
  const ip = ipVisitante(cabeceras);
  return ip ? resolverUbicacion(await paisPorIp(ip)) : base;
});
