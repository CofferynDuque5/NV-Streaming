import type { MetadataRoute } from 'next';
import { leerCatalogo, leerPaginasPublicadas } from '@/lib/sitio';

const ORIGEN = process.env.WEB_ORIGEN ?? 'http://localhost:3000';

/** Se genera en cada petición: así incluye los servicios que se agregan al catálogo. */
export const dynamic = 'force-dynamic';

/** Páginas públicas de la tienda para los buscadores. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [catalogo, paginas] = await Promise.all([leerCatalogo(), leerPaginasPublicadas()]);
  const fijas = ['', '/catalogo', '/planes', '/revendedores/ganancias', '/politicas'];
  const fechas = new Map(paginas.map((p) => [p.ruta, p.publicadaEn]));
  const portada = fechas.get('/');
  return [
    ...fijas.map((ruta) => ({
      url: `${ORIGEN}${ruta}`,
      ...(ruta === '' && portada ? { lastModified: portada } : {}),
    })),
    // Las que el equipo creó y publicó en el editor («Quiénes somos», ayuda…).
    ...paginas
      .filter((p) => p.ruta !== '/')
      .map((p) => ({ url: `${ORIGEN}${p.ruta}`, lastModified: p.publicadaEn })),
    ...(catalogo?.servicios ?? []).map((s) => ({ url: `${ORIGEN}/catalogo/${s.slug}` })),
  ];
}
