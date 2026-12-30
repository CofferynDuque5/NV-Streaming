import {
  COOKIE_MONEDA,
  COOKIE_MONEDA_ANTERIOR,
  DURACION_COOKIE_MONEDA_SEGUNDOS,
  esMoneda,
  NOMBRES_COOKIE_SESION,
} from '@nv/shared';
import { type NextRequest, NextResponse } from 'next/server';
import { CABECERA_NONCE, politicaContenido } from '@/lib/csp';

const API = process.env.API_URL_INTERNA ?? 'http://localhost:4000';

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
 * En toda la web, ?moneda= es la orden del selector de moneda (ver `elegirMoneda`).
 */
export async function proxy(peticion: NextRequest) {
  if (peticion.nextUrl.searchParams.has('moneda')) return elegirMoneda(peticion);
  const ruta = peticion.nextUrl.pathname;
  if (esPanel(ruta) && !NOMBRES_COOKIE_SESION.some((n) => peticion.cookies.has(n))) {
    const destino = new URL('/ingresar', peticion.url);
    if (ruta !== '/panel') destino.searchParams.set('siguiente', ruta + peticion.nextUrl.search);
    return NextResponse.redirect(destino);
  }
  const respuesta = continuar(peticion);
  if (peticion.cookies.has(COOKIE_MONEDA_ANTERIOR))
    respuesta.cookies.delete(COOKIE_MONEDA_ANTERIOR);
  return respuesta;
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
 * La persona hizo clic en el selector de esta misma web. Una precarga del navegador o de
 * Next, o un enlace compartido con ?moneda=, no es una elección suya.
 */
function esEleccion(peticion: NextRequest): boolean {
  const c = peticion.headers;
  if (
    c.has('next-router-prefetch') ||
    /prefetch/.test(c.get('sec-purpose') ?? c.get('purpose') ?? '')
  )
    return false;
  const sitio = c.get('sec-fetch-site');
  if (sitio) return sitio === 'same-origin';
  // Navegadores antiguos o sin HTTPS no envían Sec-Fetch-Site.
  try {
    return new URL(c.get('referer') ?? '').host === c.get('host');
  } catch {
    return false;
  }
}

/**
 * Guarda la moneda elegida (cookie de un año y, con sesión, el perfil) y vuelve a la
 * misma página sin ?moneda=, para que al compartir el enlace no viaje la elección.
 */
async function elegirMoneda(peticion: NextRequest) {
  const destino = peticion.nextUrl.clone();
  const moneda = destino.searchParams.get('moneda');
  destino.searchParams.delete('moneda');
  const respuesta = NextResponse.redirect(destino);
  if (!esMoneda(moneda) || !esEleccion(peticion)) return respuesta;
  respuesta.cookies.set(COOKIE_MONEDA, moneda, {
    path: '/',
    maxAge: DURACION_COOKIE_MONEDA_SEGUNDOS,
    sameSite: 'lax',
    secure: peticion.nextUrl.protocol === 'https:',
  });
  await guardarEnPerfil(peticion, moneda);
  return respuesta;
}

/** Con sesión, la elección se guarda en el perfil. Si falla, queda la cookie. */
async function guardarEnPerfil(peticion: NextRequest, moneda: string) {
  const sesion = NOMBRES_COOKIE_SESION.map((n) => peticion.cookies.get(n)).find(Boolean);
  if (!sesion) return;
  try {
    await fetch(`${API}/api/v1/cuenta/moneda-tienda`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: `${sesion.name}=${sesion.value}`,
        // `esEleccion` ya comprobó que la petición sale de esta misma web.
        'sec-fetch-site': 'same-origin',
        'user-agent': peticion.headers.get('user-agent') ?? '',
        'x-forwarded-for': peticion.headers.get('x-forwarded-for') ?? '',
      },
      body: JSON.stringify({ moneda }),
      signal: AbortSignal.timeout(2000),
    });
  } catch (error) {
    console.error('No se pudo guardar la moneda elegida en el perfil.', error);
  }
}

export const config = {
  // Todo menos la API, los archivos de Next y los archivos estáticos (con extensión).
  matcher: ['/((?!api/|_next/|.*\\.[a-z0-9]+$).*)'],
};
