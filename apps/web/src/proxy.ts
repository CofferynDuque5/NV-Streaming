import {
  COOKIE_MONEDA,
  DURACION_COOKIE_MONEDA_SEGUNDOS,
  esMoneda,
  NOMBRES_COOKIE_SESION,
} from '@nv/shared';
import { type NextRequest, NextResponse } from 'next/server';
import { CABECERA_NONCE, politicaContenido } from '@/lib/csp';

/** Rutas de los paneles: sin cookie de sesión se redirige al inicio de sesión. */
const PANELES = [
  '/admin',
  '/editor',
  '/revendedor',
  '/cuenta',
  '/ajustes',
  '/panel',
  '/configurar-2fa',
  '/verificacion-2fa',
];

function esPanel(ruta: string) {
  return PANELES.some((p) => ruta === p || ruta.startsWith(`${p}/`));
}

/**
 * Comprobación optimista: sin cookie de sesión no tiene sentido pintar un
 * panel, así que se redirige al inicio de sesión recordando la página. La
 * validación real (sesión, 2FA, rol) la hacen el servidor de la web y la API.
 * En toda la web, la moneda elegida con ?moneda= se recuerda en una cookie.
 */
export function proxy(peticion: NextRequest) {
  const ruta = peticion.nextUrl.pathname;
  if (esPanel(ruta) && !NOMBRES_COOKIE_SESION.some((n) => peticion.cookies.has(n))) {
    const destino = new URL('/ingresar', peticion.url);
    if (ruta !== '/panel') destino.searchParams.set('siguiente', ruta + peticion.nextUrl.search);
    return NextResponse.redirect(destino);
  }
  return recordarMoneda(peticion);
}

/** Deja pasar la petición con la política de contenido y el nonce de esta visita. */
function continuar(peticion: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const politica = politicaContenido(nonce);
  const cabeceras = new Headers(peticion.headers);
  cabeceras.set(CABECERA_NONCE, nonce);
  cabeceras.set('Content-Security-Policy', politica);
  const respuesta = NextResponse.next({ request: { headers: cabeceras } });
  respuesta.headers.set('Content-Security-Policy', politica);
  return respuesta;
}

/**
 * Si la persona eligió una moneda en el selector (?moneda=), se recuerda un año.
 * La cookie también se pasa a esta misma petición, para que la cabecera y los
 * precios de la página la usen desde ya.
 */
function recordarMoneda(peticion: NextRequest) {
  const moneda = peticion.nextUrl.searchParams.get('moneda');
  if (!esMoneda(moneda) || peticion.cookies.get(COOKIE_MONEDA)?.value === moneda) {
    return continuar(peticion);
  }
  peticion.cookies.set(COOKIE_MONEDA, moneda);
  const respuesta = continuar(peticion);
  respuesta.cookies.set(COOKIE_MONEDA, moneda, {
    path: '/',
    maxAge: DURACION_COOKIE_MONEDA_SEGUNDOS,
    sameSite: 'lax',
    secure: peticion.nextUrl.protocol === 'https:',
  });
  return respuesta;
}

export const config = {
  // Todo menos la API, los archivos de Next y los archivos estáticos (con extensión).
  matcher: ['/((?!api/|_next/|.*\\.[a-z0-9]+$).*)'],
};
