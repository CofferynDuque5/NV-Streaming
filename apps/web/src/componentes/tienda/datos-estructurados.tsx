import type { Moneda, PlanPublico } from '@nv/shared';

export const ORIGEN_WEB = process.env.WEB_ORIGEN ?? 'http://localhost:3000';
const absoluta = (ruta: string) => new URL(ruta, ORIGEN_WEB).toString();

/**
 * Datos para buscadores (schema.org, JSON-LD). Es un bloque de datos, no un script: la
 * política de contenido no lo bloquea. «<» va escapado para que un nombre escrito por el
 * equipo no pueda cerrar la etiqueta.
 */
export function DatosEstructurados({ datos }: { datos: Record<string, unknown> }) {
  const json = JSON.stringify({ '@context': 'https://schema.org', ...datos }).replace(
    /</g,
    '\\u003c',
  );
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}

/** Migas de pan (`BreadcrumbList`). El último paso es la página actual. */
export function datosMigas(pasos: { texto: string; href?: string }[], actual: string) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: pasos.map((p, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: p.texto,
      item: absoluta(p.href ?? actual),
    })),
  };
}

/**
 * Servicio con sus planes (`Product` con un `Offer` por plan) en la moneda que ve la visita,
 * para que coincida con el precio en pantalla. Los planes sin precio en esa moneda no van;
 * `null` si no queda ninguno (un producto sin oferta no sirve en buscadores).
 */
export function datosProducto({
  nombre,
  slug,
  descripcion,
  imagen,
  categoria,
  planes,
  moneda,
}: {
  nombre: string;
  slug: string;
  descripcion: string;
  imagen: string | null;
  categoria: string | null;
  planes: PlanPublico[];
  moneda: Moneda;
}) {
  const url = absoluta(`/catalogo/${slug}`);
  const ofertas = planes.flatMap((p) => {
    const precio = p.precios[moneda]?.precio;
    if (!precio) return [];
    return [
      {
        '@type': 'Offer',
        name: p.nombre,
        price: precio,
        priceCurrency: moneda,
        availability: `https://schema.org/${p.agotado ? 'OutOfStock' : 'InStock'}`,
        url: `${url}?plan=${p.id}`,
        seller: { '@type': 'Organization', name: 'NV Streaming' },
      },
    ];
  });
  if (ofertas.length === 0) return null;
  return {
    '@type': 'Product',
    '@id': `${url}#producto`,
    name: nombre,
    description: descripcion,
    url,
    ...(imagen ? { image: absoluta(imagen) } : {}),
    ...(categoria ? { category: categoria } : {}),
    offers: ofertas,
  };
}
