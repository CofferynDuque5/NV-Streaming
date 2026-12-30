import { permanentRedirect } from 'next/navigation';

/**
 * La antigua página de planes ahora es el catálogo. Se conservan el
 * universo y la búsqueda para que los enlaces viejos sigan funcionando.
 */
export default async function Planes({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = await searchParams;
  const destino = new URLSearchParams();
  for (const clave of ['categoria', 'q']) {
    const v = p[clave];
    if (typeof v === 'string' && v) destino.set(clave, v);
  }
  const consulta = destino.toString();
  permanentRedirect(consulta ? `/catalogo?${consulta}` : '/catalogo');
}
