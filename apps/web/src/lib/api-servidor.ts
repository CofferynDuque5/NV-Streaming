import { NOMBRES_COOKIE_SESION } from '@nv/shared';
import { cookies } from 'next/headers';

const API = process.env.API_URL_INTERNA ?? 'http://localhost:4000';

/**
 * Lectura desde componentes de servidor: reenvía solo la cookie de sesión a la API.
 * React guarda la respuesta de cada lectura idéntica durante el render, también las fallidas:
 * `sinMemoria` la pide de verdad otra vez (pasar una señal desactiva esa memoria).
 */
export async function leerApi<T>(
  ruta: string,
  { sinMemoria = false }: { sinMemoria?: boolean } = {},
): Promise<{ estado: number; datos: T | null }> {
  const almacen = await cookies();
  // Todas las que haya: la API lee la suya. Con una sola, una cookie vieja del otro nombre
  // (p. ej. la de HTTPS en localhost) tapaba a la válida y parecía que no había sesión.
  const cookie = NOMBRES_COOKIE_SESION.map((n) => {
    const valor = almacen.get(n)?.value;
    return valor ? `${n}=${valor}` : null;
  })
    .filter(Boolean)
    .join('; ');
  if (!cookie) return { estado: 401, datos: null };

  const r = await fetch(`${API}/api/v1${ruta}`, {
    headers: { cookie },
    cache: 'no-store',
    ...(sinMemoria ? { signal: new AbortController().signal } : {}),
  });
  return { estado: r.status, datos: r.ok ? ((await r.json()) as T) : null };
}
