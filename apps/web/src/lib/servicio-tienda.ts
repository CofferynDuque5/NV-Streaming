import { type CatalogoPublico, type ServicioTienda, serviciosTienda } from '@nv/shared';
import { cache } from 'react';
import { leerCatalogo } from './sitio';
import { catalogoTienda } from './tienda';

/** Servicio de la tienda por su dirección, con el catálogo del que salió. */
export const servicioDe = cache(
  async (
    slug: string,
  ): Promise<{
    item: ServicioTienda;
    todos: ServicioTienda[];
    catalogo: CatalogoPublico;
  } | null> => {
    const buscar = (catalogo: CatalogoPublico | null) => {
      if (!catalogo) return null;
      const todos = serviciosTienda(catalogo);
      const item = todos.find((s) => s.servicio.slug === slug);
      return item ? { item, todos, catalogo } : null;
    };
    // Un servicio recién creado aún no está en la copia en caché: se lee de nuevo sin ella.
    return buscar(await catalogoTienda()) ?? (await catalogoFresco().then(buscar));
  },
);

/** Catálogo sin caché, una sola vez por petición. */
const catalogoFresco = cache(() => leerCatalogo(true));
