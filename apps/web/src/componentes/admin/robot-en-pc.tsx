'use client';

import type { PcVinculada, RobotPcPublico } from '@nv/shared';
import { Copy, Laptop } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { Campo } from '@/componentes/ui/campo';
import { ErrorGeneral, useAccion } from './piezas';

const sinCambios = () => () => undefined;

const CARPETA = '"%USERPROFILE%\\nv-robot"';

/** Comando de CMD que instala NV Robot y deja la PC vinculada (lleva la llave). */
function comandoInstalar(origen: string, llave: string) {
  return (
    `mkdir ${CARPETA} 2>nul & cd /d ${CARPETA} && ` +
    `curl -fsSLo nv-robot.mjs ${origen}/api/v1/robot-pc/programa && ` +
    `npm i --no-audit --no-fund playwright-core@1.63.0 && ` +
    `node nv-robot.mjs --vincular ${llave} --servidor ${origen}`
  );
}

/** Comando de CMD para abrir NV Robot las siguientes veces (baja la última versión). */
function comandoAbrir(origen: string) {
  return (
    `cd /d ${CARPETA} && curl -fsSLo nv-robot.mjs ${origen}/api/v1/robot-pc/programa && ` +
    `node nv-robot.mjs`
  );
}

function Comando({ texto }: { texto: string }) {
  const [copiado, setCopiado] = useState(false);
  async function copiar() {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2_000);
    } catch {
      setCopiado(false);
    }
  }
  return (
    <div className="grid gap-1">
      <code className="block overflow-x-auto rounded-lg bg-black/30 px-3 py-2 font-mono text-xs break-all text-tinta">
        {texto}
      </code>
      <Boton
        tamano="sm"
        variante="fantasma"
        className="justify-self-start"
        onClick={() => void copiar()}
      >
        <Copy className="size-3.5" aria-hidden="true" /> {copiado ? 'Copiado' : 'Copiar'}
      </Boton>
    </div>
  );
}

const hace = (iso: string | null) => {
  if (!iso) return 'nunca se ha conectado';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'conectada ahora';
  if (min < 60) return `vista hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `vista hace ${h} h` : `vista hace ${Math.round(h / 24)} días`;
};

/**
 * «Robot en tu PC»: el programa NV Robot de una PC vinculada hace las tareas de esta
 * plataforma en el Chrome de esa PC, con su internet. Aquí se vincula y se quita.
 */
export function RobotEnPc({
  pcs,
  puedeVincular,
}: {
  pcs: RobotPcPublico[];
  /** Vincular pide permiso para ver claves (la PC recibe las claves de las cuentas). */
  puedeVincular: boolean;
}) {
  const { ejecutar, cargando, error, campos } = useAccion();
  const [nombre, setNombre] = useState('');
  const [nueva, setNueva] = useState<PcVinculada | null>(null);
  // La dirección de este panel (en el servidor aún no se sabe).
  const origen = useSyncExternalStore(
    sinCambios,
    () => window.location.origin,
    () => '',
  );

  async function vincular() {
    const r = await ejecutar<PcVinculada>('POST', '/gestion-automatica/pcs', { nombre });
    if (r) {
      setNueva(r.datos);
      setNombre('');
    }
  }

  async function quitar(pc: RobotPcPublico) {
    if (!window.confirm(`¿Quitar «${pc.nombre}»? NV Robot dejará de funcionar en esa PC.`)) return;
    await ejecutar('DELETE', `/gestion-automatica/pcs/${pc.id}`);
  }

  const conectada = pcs.some((p) => p.conectada);

  return (
    <div className="grid gap-3 rounded-xl border border-borde p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-tinta">
        <Laptop className="size-4 text-cian" aria-hidden="true" /> Robot en tu PC
      </p>
      <p className="text-xs text-tinta-suave">
        Las tareas las hace el programa NV Robot en tu PC, con tu Chrome y tu internet. Si sale un
        captcha o un código, lo resuelves en esa ventana de Chrome y pulsas ENTER en NV Robot.
        Necesitas Node.js (nodejs.org, versión LTS) y Google Chrome en la PC.
      </p>

      {!conectada && (
        <Alerta tono="aviso">
          Ninguna PC tiene NV Robot abierto: las tareas esperarán en cola hasta que lo abras.
        </Alerta>
      )}

      {pcs.length > 0 && (
        <ul className="grid gap-2">
          {pcs.map((pc) => (
            <li key={pc.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                <span className="font-semibold text-tinta">{pc.nombre}</span>{' '}
                <span className={pc.conectada ? 'text-exito' : 'text-tinta-tenue'}>
                  · {pc.conectada ? 'NV Robot abierto' : hace(pc.ultimaVezEn)}
                </span>
              </span>
              <Boton
                tamano="sm"
                variante="fantasma"
                cargando={cargando}
                onClick={() => void quitar(pc)}
              >
                Quitar
              </Boton>
            </li>
          ))}
        </ul>
      )}

      {pcs.length > 0 && origen && (
        <div className="grid gap-1 text-xs text-tinta-suave">
          <span>Para abrir NV Robot en una PC ya vinculada, pega esto en CMD:</span>
          <Comando texto={comandoAbrir(origen)} />
        </div>
      )}

      {nueva && origen && (
        <div className="grid gap-1 text-xs text-tinta-suave">
          <Alerta tono="exito" titulo={`«${nueva.nombre}» vinculada`}>
            Abre CMD en esa PC, pega este comando y deja la ventana abierta. Lleva la llave de la
            PC: no lo compartas. Solo se muestra esta vez.
          </Alerta>
          <Comando texto={comandoInstalar(origen, nueva.llave)} />
        </div>
      )}

      {puedeVincular ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void vincular();
          }}
        >
          <Campo
            etiqueta="Nombre de la PC"
            placeholder="PC de la oficina"
            value={nombre}
            maxLength={60}
            onChange={(e) => setNombre(e.target.value)}
            error={campos?.['nombre']}
            className="min-w-48 flex-1"
          />
          <Boton type="submit" tamano="sm" cargando={cargando} disabled={!nombre.trim()}>
            Vincular PC
          </Boton>
        </form>
      ) : (
        <p className="text-xs text-tinta-tenue">
          Para vincular una PC hace falta permiso para ver claves.
        </p>
      )}
      <ErrorGeneral error={error} />
    </div>
  );
}
