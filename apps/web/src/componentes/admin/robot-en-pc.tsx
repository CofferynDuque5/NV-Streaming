'use client';

import {
  NOMBRE_PROGRAMA_PC,
  type PcVinculada,
  PLATAFORMAS_NV_ROBOT,
  type PlataformaRobot,
  PROGRAMAS_PC,
  type ProgramaPc,
  type RobotPcPublico,
} from '@nv/shared';
import { Copy, Laptop } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { Campo } from '@/componentes/ui/campo';
import { clasesEntrada } from '@/componentes/ui/clases';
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
      <code
        translate="no"
        className="block overflow-x-auto rounded-lg bg-black/30 px-3 py-2 font-mono text-xs break-all text-tinta"
      >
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

const nvRobotSabe = (p: PlataformaRobot) => (PLATAFORMAS_NV_ROBOT as readonly string[]).includes(p);

/**
 * «Robot en tu PC»: el programa de una PC vinculada (NV ACCESS, o el NV Robot de antes)
 * hace las tareas en el Chrome de esa PC, con su internet. Aquí se crea y se quita su llave.
 */
export function RobotEnPc({
  pcs,
  puedeVincular,
  plataforma,
}: {
  pcs: RobotPcPublico[];
  /** Vincular pide permiso para ver claves (la PC recibe las claves de las cuentas). */
  puedeVincular: boolean;
  plataforma: PlataformaRobot;
}) {
  const { ejecutar, cargando, error, campos } = useAccion();
  const [nombre, setNombre] = useState('');
  const [programa, setPrograma] = useState<ProgramaPc>('nv_access');
  const [nueva, setNueva] = useState<PcVinculada | null>(null);
  // La dirección de este panel (en el servidor aún no se sabe).
  const origen = useSyncExternalStore(
    sinCambios,
    () => window.location.origin,
    () => '',
  );

  async function vincular() {
    const r = await ejecutar<PcVinculada>('POST', '/gestion-automatica/pcs', { nombre, programa });
    if (r) {
      setNueva(r.datos);
      setNombre('');
    }
  }

  async function quitar(pc: RobotPcPublico) {
    if (
      !window.confirm(
        `¿Quitar «${pc.nombre}»? Su llave deja de servir y ${NOMBRE_PROGRAMA_PC[pc.programa]} dejará de funcionar en esa PC.`,
      )
    ) {
      return;
    }
    if (nueva?.id === pc.id) setNueva(null);
    await ejecutar('DELETE', `/gestion-automatica/pcs/${pc.id}`);
  }

  // Las PCs que pueden hacer esta plataforma (NV Robot solo sabe Disney+ y Prime Video).
  const sirven = pcs.filter((p) => p.programa === 'nv_access' || nvRobotSabe(plataforma));
  const conectada = sirven.some((p) => p.conectada);
  const hayNvRobot = pcs.some((p) => p.programa === 'nv_robot');

  return (
    <div className="grid gap-3 rounded-xl border border-borde p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-tinta">
        <Laptop className="size-4 text-cian" aria-hidden="true" /> Robot en tu PC
      </p>
      <p className="text-xs text-tinta-suave">
        Las tareas las hace NV ACCESS en tu PC, con tu Chrome y tu internet. En NV ACCESS pon la
        «Dirección del panel» y la «Llave del robot» que salen aquí al crear la llave. Si sale un
        captcha o un código, lo resuelves en esa PC.
      </p>

      {origen && (
        <div className="grid gap-1 text-xs text-tinta-suave">
          <span className="font-semibold text-tinta">Dirección del panel</span>
          <Comando texto={origen} />
        </div>
      )}

      {!conectada && (
        <Alerta tono="aviso">
          {sirven.length === 0 && pcs.length > 0
            ? 'NV Robot no sabe hacer esta plataforma: crea una llave para NV ACCESS.'
            : 'Ninguna PC está conectada: las tareas esperarán en cola hasta que abras NV ACCESS.'}
        </Alerta>
      )}

      {pcs.length > 0 && (
        <ul className="grid gap-2">
          {pcs.map((pc) => (
            <li key={pc.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                <span className="font-semibold text-tinta">{pc.nombre}</span>{' '}
                <span className="text-tinta-tenue">· {NOMBRE_PROGRAMA_PC[pc.programa]}</span>{' '}
                <span className={pc.conectada ? 'text-exito' : 'text-tinta-tenue'}>
                  · {pc.conectada ? 'conectada' : hace(pc.ultimaVezEn)}
                </span>
                {pc.ultimaVezEn && (
                  <span className="block text-xs text-tinta-tenue">
                    Última conexión: {new Date(pc.ultimaVezEn).toLocaleString('es-VE')}
                  </span>
                )}
              </span>
              <Boton
                tamano="sm"
                variante="fantasma"
                cargando={cargando}
                onClick={() => void quitar(pc)}
              >
                Quitar llave
              </Boton>
            </li>
          ))}
        </ul>
      )}

      {nueva && origen && nueva.programa === 'nv_access' && (
        <div className="grid gap-2 text-xs text-tinta-suave">
          <Alerta tono="exito" titulo={`Llave de «${nueva.nombre}» creada`}>
            Copia la llave en NV ACCESS, en «Llave del robot». Solo se muestra esta vez: no la
            compartas ni la mandes por chat. Si la pierdes, quítala y crea otra.
          </Alerta>
          <span className="font-semibold text-tinta">Llave del robot</span>
          <Comando texto={nueva.llave} />
        </div>
      )}

      {nueva && origen && nueva.programa === 'nv_robot' && (
        <div className="grid gap-1 text-xs text-tinta-suave">
          <Alerta tono="exito" titulo={`«${nueva.nombre}» vinculada`}>
            Abre CMD en esa PC, pega este comando y deja la ventana abierta. Lleva la llave de la
            PC: no lo compartas. Solo se muestra esta vez.
          </Alerta>
          <Comando texto={comandoInstalar(origen, nueva.llave)} />
        </div>
      )}

      {hayNvRobot && origen && (
        <details className="text-xs text-tinta-suave">
          <summary className="cursor-pointer">Abrir NV Robot (el programa de antes)</summary>
          <div className="mt-2 grid gap-1">
            <span>En una PC ya vinculada con NV Robot, pega esto en CMD:</span>
            <Comando texto={comandoAbrir(origen)} />
          </div>
        </details>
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
          <label className="grid gap-1 text-xs text-tinta-suave">
            Programa
            <select
              className={clasesEntrada}
              value={programa}
              onChange={(e) => setPrograma(e.target.value as ProgramaPc)}
            >
              {PROGRAMAS_PC.map((p) => (
                <option key={p} value={p}>
                  {NOMBRE_PROGRAMA_PC[p]}
                </option>
              ))}
            </select>
          </label>
          <Boton type="submit" tamano="sm" cargando={cargando} disabled={!nombre.trim()}>
            Crear llave
          </Boton>
        </form>
      ) : (
        <p className="text-xs text-tinta-tenue">
          Para crear la llave de una PC hace falta permiso para ver claves.
        </p>
      )}
      <ErrorGeneral error={error} />
    </div>
  );
}
