import { type Permiso, type Rol, rutaInicio, type SesionActual } from '@nv/shared';
import { redirect, unstable_rethrow } from 'next/navigation';
import { cache } from 'react';
import { leerApi } from './api-servidor';

/** Esperas antes de repetir la lectura de la sesión cuando la API falla un momento. */
const ESPERAS_REINTENTO_MS = [200, 600];
/** Pasado este tiempo ya no se repite: la persona no espera más de la cuenta. */
const TOPE_REINTENTOS_MS = 3_000;

/**
 * Sesión de la petición actual (una sola consulta por render), o null si no hay.
 *
 * Solo un 401 significa eso. Cualquier otro fallo (la API reiniciándose, la base que no
 * respondió a tiempo) se reintenta y, si sigue, es un error: tratarlo como «sin sesión»
 * mandaba a /ingresar a quien la tenía abierta y parecía que se había cerrado sola.
 */
export const obtenerSesion = cache(async (): Promise<SesionActual | null> => {
  const inicio = Date.now();
  for (let intento = 0; ; intento += 1) {
    let fallo: string;
    try {
      const { estado, datos } = await leerApi<SesionActual>('/auth/sesion', { sinMemoria: true });
      if (estado === 401) return null;
      if (estado === 200 && datos) return datos;
      fallo = String(estado);
    } catch (e) {
      // Señales internas de Next.js (página dinámica, redirecciones): no son fallos de la API.
      unstable_rethrow(e);
      fallo = e instanceof Error ? e.message : 'sin conexión';
    }
    const espera = ESPERAS_REINTENTO_MS[intento];
    if (espera === undefined || Date.now() - inicio > TOPE_REINTENTOS_MS)
      throw new Error(`La API no respondió al leer la sesión (${fallo}).`);
    await new Promise((listo) => setTimeout(listo, espera));
  }
});

/**
 * Exige una sesión completa. Redirige a quien no la tiene, a quien le falta la
 * verificación en dos pasos y a quien no tiene el rol o el permiso pedidos.
 * La API vuelve a comprobarlo todo: esto solo decide qué pantalla mostrar.
 */
export async function requerirSesion(
  opciones: { roles?: readonly Rol[]; permiso?: Permiso } = {},
): Promise<SesionActual> {
  // Si la API no responde, esto falla: se ve la página de error con «Reintentar» y la
  // sesión sigue viva.
  const sesion = await obtenerSesion();
  if (!sesion) redirect('/ingresar');
  if (sesion.pendiente === 'configurar_2fa') redirect('/configurar-2fa');
  if (sesion.pendiente === 'verificar_2fa') redirect('/verificacion-2fa');
  if (opciones.roles && !opciones.roles.includes(sesion.usuario.rol))
    redirect(rutaInicio(sesion.usuario.rol));
  if (opciones.permiso && !sesion.permisos.includes(opciones.permiso))
    redirect(rutaInicio(sesion.usuario.rol));
  return sesion;
}
