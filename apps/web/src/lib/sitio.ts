import type { CatalogoPublico, PaginaPublicada, RutaPublicada } from '@nv/shared';
import type { Metadata } from 'next';
import type { ContextoBloques } from '@/componentes/bloques/bloques';
import { catalogoTienda, leerTemaPublico, mayoristaTienda, monedaTienda } from './tienda';

const API = process.env.API_URL_INTERNA ?? 'http://localhost:4000';

/** Etiqueta de caché del contenido publicado; se invalida al publicar o cambiar el tema. */
export const ETIQUETA_SITIO = 'sitio';
const CACHE_SITIO = { next: { tags: [ETIQUETA_SITIO], revalidate: 60 } };

/**
 * Versión publicada de una página. `null` si no existe (o está archivada);
 * `undefined` si la API no respondió.
 */
export async function leerPaginaPublicada(
  ruta: string,
): Promise<PaginaPublicada | null | undefined> {
  try {
    const r = await fetch(
      `${API}/api/v1/sitio/publico/pagina?ruta=${encodeURIComponent(ruta)}`,
      CACHE_SITIO,
    );
    if (r.status === 404 || r.status === 400) return null;
    return r.ok ? ((await r.json()) as PaginaPublicada) : undefined;
  } catch {
    return undefined;
  }
}

/** Rutas y fechas de las páginas publicadas en el editor, para el mapa del sitio. */
export async function leerPaginasPublicadas(): Promise<RutaPublicada[]> {
  try {
    const r = await fetch(`${API}/api/v1/sitio/publico/paginas`, CACHE_SITIO);
    return r.ok ? ((await r.json()) as RutaPublicada[]) : [];
  } catch {
    return [];
  }
}

/**
 * Catálogo público (planes visibles con su precio en cada moneda). Con
 * `fresco`, se lee sin caché (p. ej. un servicio recién creado).
 */
export async function leerCatalogo(fresco = false): Promise<CatalogoPublico | null> {
  try {
    const r = await fetch(
      `${API}/api/v1/catalogo`,
      fresco ? { cache: 'no-store' } : { next: { tags: [ETIQUETA_SITIO], revalidate: 300 } },
    );
    return r.ok ? ((await r.json()) as CatalogoPublico) : null;
  } catch {
    return null;
  }
}

/**
 * Datos para los bloques: catálogo (con caché), moneda de la visita, métodos
 * de cobro y contacto del sitio. Los precios de revendedor se leen por petición.
 */
export async function contextoPublico(
  pagina: Pick<PaginaPublicada, 'ruta' | 'bloques'>,
  monedaPedida: string | undefined,
): Promise<ContextoBloques> {
  const [catalogo, tema, moneda] = await Promise.all([
    catalogoTienda(),
    leerTemaPublico(),
    monedaTienda(monedaPedida),
  ]);
  // Revendedor con sesión: sus precios, calculados para esta petición (nunca en caché).
  const mayorista = pagina.bloques.some((b) => TIPOS_CON_PRECIOS.has(b.tipo))
    ? await mayoristaTienda(moneda)
    : null;
  return {
    ruta: pagina.ruta,
    catalogo,
    moneda,
    mayorista,
    metodosPago: tema.metodosPago,
    contacto: tema.contacto,
  };
}

const TIPOS_CON_PRECIOS = new Set<string>(['planes', 'servicios', 'ranking', 'combos']);
/** Título y descripción para buscadores y redes a partir de la página publicada. */
export function metadatosPagina(p: { titulo: string; descripcion: string | null }): Metadata {
  return {
    title: p.titulo.includes('NV Streaming') ? { absolute: p.titulo } : p.titulo,
    ...(p.descripcion ? { description: p.descripcion } : {}),
    openGraph: { title: p.titulo, ...(p.descripcion ? { description: p.descripcion } : {}) },
  };
}
