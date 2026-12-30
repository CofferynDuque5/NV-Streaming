import { MONEDAS, type Moneda } from './monedas.js';

/**
 * Cookie con la moneda que eligió quien visita. Solo se escribe al usar el selector:
 * nunca con la moneda detectada.
 */
export const COOKIE_MONEDA = 'nv_moneda_elegida';

/**
 * Cookie anterior. La escribían también las precargas y los enlaces internos, así que
 * puede tener una moneda que nadie eligió: se ignora y se borra.
 */
export const COOKIE_MONEDA_ANTERIOR = 'nv_moneda';

/** Moneda cuando no se sabe el país: la base del catálogo, siempre disponible. */
export const MONEDA_SIN_UBICACION = 'USD' satisfies Moneda;

/**
 * Cabeceras con el país de la conexión que añaden los proxies y CDN gratuitos
 * más comunes. Solo traen el país (código ISO de 2 letras), nunca la ubicación exacta.
 */
export const CABECERAS_PAIS = [
  'cf-ipcountry', // Cloudflare
  'x-vercel-ip-country', // Vercel
  'cloudfront-viewer-country', // Amazon CloudFront
  'x-country-code', // Nginx con GeoIP u otros proxies
] as const;

/** Países con moneda propia en NV. Los demás, fuera del euro, ven los precios en USD. */
const MONEDA_POR_PAIS: ReadonlyMap<string, Moneda> = new Map<string, Moneda>([
  ['VE', 'VES'],
  ['AR', 'ARS'],
  ['CO', 'COP'],
  ['PE', 'PEN'],
]);

/** Países y territorios cuya moneda es el euro. */
const PAISES_EURO = new Set([
  'AD',
  'AT',
  'AX',
  'BE',
  'BG',
  'BL',
  'CY',
  'DE',
  'EE',
  'ES',
  'FI',
  'FR',
  'GF',
  'GP',
  'GR',
  'HR',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MC',
  'ME',
  'MF',
  'MQ',
  'MT',
  'NL',
  'PM',
  'PT',
  'RE',
  'SI',
  'SK',
  'SM',
  'VA',
  'XK',
  'YT',
]);

/** Moneda en la que NV muestra los precios en ese país. Sin país conocido, USD. */
export function monedaDePais(pais: string | null | undefined): Moneda {
  const codigo = paisValido(pais);
  if (!codigo) return MONEDA_SIN_UBICACION;
  return MONEDA_POR_PAIS.get(codigo) ?? (PAISES_EURO.has(codigo) ? 'EUR' : MONEDA_SIN_UBICACION);
}

/** Códigos que no son un país: desconocido, Tor y regiones genéricas. */
const NO_SON_PAIS = new Set(['XX', 'ZZ', 'T1', 'EU', 'AP']);

/** Código de país válido, en mayúsculas, o null. */
export function paisValido(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const codigo = valor.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(codigo) && !NO_SON_PAIS.has(codigo) ? codigo : null;
}

export function esMoneda(valor: unknown): valor is Moneda {
  return typeof valor === 'string' && (MONEDAS as readonly string[]).includes(valor);
}

export interface Ubicacion {
  /** País de la conexión, o null si no se pudo saber. */
  pais: string | null;
  moneda: Moneda;
  /** De dónde sale la moneda: la eligió la persona, el país de su conexión o ninguna de las dos. */
  origen: 'eleccion' | 'conexion' | 'predeterminada';
}

export type Cabeceras =
  Record<string, string | string[] | undefined> | { get(nombre: string): string | null };

function leer(cabeceras: Cabeceras, nombre: string): string | null {
  if (typeof (cabeceras as { get?: unknown }).get === 'function') {
    return (cabeceras as { get(n: string): string | null }).get(nombre);
  }
  const valor = (cabeceras as Record<string, string | string[] | undefined>)[nombre];
  return Array.isArray(valor) ? (valor[0] ?? null) : (valor ?? null);
}

/** País que indica la CDN en sus cabeceras, o null. */
export function paisDeCabeceras(cabeceras: Cabeceras): string | null {
  for (const nombre of CABECERAS_PAIS) {
    const pais = paisValido(leer(cabeceras, nombre));
    if (pais) return pais;
  }
  return null;
}

/** Redes privadas, locales o reservadas: son del servidor o de Docker, no de quien visita. */
const IPV4_INTERNA =
  /^(0|10|127|22[4-9]|2[3-5]\d)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const IPV6_INTERNA = /^(::1?$|f[cd]|fe[89ab]|ff)/i;

/** IP pública sin adornos (puerto, corchetes, ::ffff:), o null si no sirve para ubicar. */
export function ipPublica(valor: string | null | undefined): string | null {
  let ip = (valor ?? '').trim().replace(/^\[([^\]]+)\](:\d+)?$/, '$1');
  ip = ip.replace(/^::ffff:(?=\d+\.)/i, '').replace(/^(\d+(?:\.\d+){3}):\d+$/, '$1');
  if (/^\d+(\.\d+){3}$/.test(ip)) {
    return ip.split('.').every((n) => Number(n) <= 255) && !IPV4_INTERNA.test(ip) ? ip : null;
  }
  return /^[0-9a-f:]{3,39}$/i.test(ip) && ip.includes(':') && !IPV6_INTERNA.test(ip) ? ip : null;
}

/**
 * IP de quien visita, solo para sugerir la moneda (nunca para seguridad): la que fija
 * Caddy y, si esa es interna porque hay otro proxy o un túnel delante, la primera
 * pública de las demás cabeceras.
 */
export function ipVisitante(cabeceras: Cabeceras): string | null {
  const candidatas = [
    leer(cabeceras, 'x-real-ip'),
    leer(cabeceras, 'cf-connecting-ip'),
    ...(leer(cabeceras, 'x-forwarded-for') ?? '').split(','),
  ];
  for (const c of candidatas) {
    const ip = ipPublica(c);
    if (ip) return ip;
  }
  return null;
}

/**
 * Moneda sugerida para quien visita, en orden: la que eligió (cookie), la del país de
 * su conexión y USD. El idioma del navegador no cuenta: «es-ES» es un idioma muy usado
 * en toda América y no dice dónde está la persona.
 */
export function resolverUbicacion(pais: string | null, monedaElegida?: string | null): Ubicacion {
  if (esMoneda(monedaElegida)) return { pais, moneda: monedaElegida, origen: 'eleccion' };
  return { pais, moneda: monedaDePais(pais), origen: pais ? 'conexion' : 'predeterminada' };
}
