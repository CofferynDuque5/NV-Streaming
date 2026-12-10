'use client';

import { esPlataformaRobot, NOMBRE_PLATAFORMA_ROBOT } from '@nv/shared';
import { XCircle } from 'lucide-react';
import { Boton } from '@/componentes/ui/boton';
import { ErrorGeneral, useAccion } from './piezas';

export interface PendientesNvAccess {
  total: number;
  porPlataforma: Record<string, number>;
}

const nombre = (p: string) => (esPlataformaRobot(p) ? NOMBRE_PLATAFORMA_ROBOT[p] : p);

/** Tareas que quedaron pendientes para NV ACCESS, con un botón para cancelarlas todas. */
export function TareasPendientes({
  datos,
  puedeCancelar,
}: {
  datos: PendientesNvAccess;
  puedeCancelar: boolean;
}) {
  const { ejecutar, cargando, error } = useAccion();
  const filas = Object.entries(datos.porPlataforma).sort((a, b) => b[1] - a[1]);

  async function cancelar() {
    const texto = `¿Cancelar las ${datos.total} tareas pendientes de todas las plataformas? Si NV ACCESS está haciendo una, se detiene.`;
    if (!window.confirm(texto)) return;
    await ejecutar('POST', '/gestion-automatica/pendientes/cancelar');
  }

  return (
    <div className="grid gap-3 rounded-xl border border-borde p-4">
      <p className="text-sm font-semibold text-tinta">Tareas pendientes</p>
      {datos.total === 0 ? (
        <p className="text-xs text-tinta-tenue">No hay tareas pendientes.</p>
      ) : (
        <>
          <ul className="grid gap-1 text-sm text-tinta-suave">
            {filas.map(([p, n]) => (
              <li key={p}>
                {nombre(p)}: <span className="font-semibold text-tinta">{n}</span>
              </li>
            ))}
          </ul>
          {puedeCancelar && (
            <Boton
              tamano="sm"
              variante="secundario"
              className="justify-self-start"
              cargando={cargando}
              onClick={() => void cancelar()}
            >
              <XCircle className="size-4" aria-hidden="true" />
              Cancelar las {datos.total} pendientes
            </Boton>
          )}
        </>
      )}
      <ErrorGeneral error={error} />
    </div>
  );
}
