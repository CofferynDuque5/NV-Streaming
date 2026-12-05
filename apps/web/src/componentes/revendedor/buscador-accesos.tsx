'use client';

import { Search } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { Vacio } from '@/componentes/cliente/piezas-cuenta';

/** Sin mayúsculas ni acentos: «José» se encuentra escribiendo «jose». */
const plano = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export interface AccesoBuscable {
  clave: string;
  /** Lo que se busca: cliente, servicio, plan, perfil… */
  texto: string;
  nodo: ReactNode;
}

/** Buscador de «Accesos de clientes»: filtra las tarjetas por cliente, servicio o perfil. */
export function BuscadorAccesos({ items }: { items: AccesoBuscable[] }) {
  const [busqueda, setBusqueda] = useState('');
  const indice = useMemo(() => items.map((i) => ({ ...i, plano: plano(i.texto) })), [items]);
  const palabras = plano(busqueda).split(/\s+/).filter(Boolean);
  const visibles = palabras.length
    ? indice.filter((i) => palabras.every((p) => i.plano.includes(p)))
    : indice;

  return (
    <>
      <label className="relative flex items-center">
        <Search
          className="pointer-events-none absolute left-3 size-4 text-tinta-tenue"
          aria-hidden="true"
        />
        <input
          type="search"
          value={busqueda}
          onChange={(e) => setBusqueda(e.currentTarget.value)}
          placeholder="Buscar cliente, servicio o perfil"
          aria-label="Buscar cliente, servicio o perfil"
          className="h-10 w-full min-w-0 rounded-xl border border-borde bg-hundida pr-3 pl-9 text-sm sm:max-w-sm"
        />
      </label>
      {palabras.length > 0 && (
        <p className="text-xs text-tinta-suave">
          {visibles.length === 1 ? '1 resultado' : `${visibles.length} resultados`}
        </p>
      )}
      {visibles.length === 0 ? (
        <Vacio>No hay accesos que coincidan con «{busqueda.trim()}».</Vacio>
      ) : (
        visibles.map((i) => <div key={i.clave}>{i.nodo}</div>)
      )}
    </>
  );
}
