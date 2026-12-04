'use client';

import type { PruebaProxySpotify, SalidaPlataforma as Salida } from '@nv/shared';
import { Wifi } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { ErrorGeneral, useAccion } from './piezas';

const OPCIONES: { valor: Salida; nombre: string; detalle: string }[] = [
  { valor: 'proxy', nombre: 'Proxy', detalle: 'Sale por el proxy guardado (con el país elegido).' },
  {
    valor: 'casa',
    nombre: 'Mi internet',
    detalle: 'Sale por el internet de tu PC, con la ventana del túnel abierta.',
  },
  { valor: 'servidor', nombre: 'Servidor', detalle: 'Sale con la IP del servidor, sin proxy.' },
  {
    valor: 'pc',
    nombre: 'Mi PC',
    detalle: 'Las tareas las hace NV Robot en tu PC, con tu Chrome y tu internet.',
  },
];

/**
 * Por dónde sale a internet el robot en esta plataforma: el proxy, el internet de la PC
 * (túnel SSH que se deja abierto) o la IP del servidor. Con «Probar» se ve la IP y el país.
 */
export function SalidaRobot({
  rutaGuardar,
  rutaProbar,
  inicial,
  conProxy,
  comandoTunel,
  conPc = false,
  children,
}: {
  rutaGuardar: string;
  rutaProbar: string;
  inicial: Salida;
  conProxy: boolean;
  comandoTunel: string | null;
  /** Ofrece «Mi PC» (Robot en tu PC: solo Disney+ y Prime Video). */
  conPc?: boolean;
  /** Lo que se muestra con «Mi PC» elegida (las PCs vinculadas). */
  children?: ReactNode;
}) {
  const { ejecutar, cargando, error } = useAccion();
  const [salida, setSalida] = useState<Salida>(inicial);
  const [prueba, setPrueba] = useState<PruebaProxySpotify | null>(null);

  async function elegir(valor: Salida) {
    if (valor === salida) return;
    setPrueba(null);
    const r = await ejecutar('PUT', rutaGuardar, { salida: valor });
    if (r) setSalida(valor);
  }

  async function probar() {
    setPrueba(null);
    const r = await ejecutar<PruebaProxySpotify>('POST', rutaProbar);
    if (r) setPrueba(r.datos);
  }

  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 flex items-center gap-2 text-xs text-tinta-suave">
        <Wifi className="size-3.5 text-cian" aria-hidden="true" /> Salida del robot a internet
      </legend>
      <div className="flex flex-wrap items-center gap-2" role="radiogroup">
        {OPCIONES.filter((o) => conPc || o.valor !== 'pc').map((o) => (
          <Boton
            key={o.valor}
            tamano="sm"
            variante={salida === o.valor ? 'primario' : 'secundario'}
            role="radio"
            aria-checked={salida === o.valor}
            title={o.detalle}
            disabled={cargando}
            onClick={() => void elegir(o.valor)}
          >
            {o.nombre}
          </Boton>
        ))}
        {salida !== 'pc' && (
          <Boton tamano="sm" variante="fantasma" cargando={cargando} onClick={() => void probar()}>
            Probar
          </Boton>
        )}
      </div>
      <p className="text-xs text-tinta-tenue">
        {OPCIONES.find((o) => o.valor === salida)?.detalle}
        {salida === 'proxy' && !conProxy && ' No hay proxy guardado: sale por el servidor.'}
      </p>
      {salida === 'casa' &&
        (comandoTunel ? (
          <div className="grid gap-1 text-xs text-tinta-suave">
            <span>
              En tu PC abre CMD, pega esto y deja la ventana abierta mientras trabaja el robot (te
              pide la clave del servidor):
            </span>
            <code className="block overflow-x-auto rounded-lg bg-black/30 px-3 py-2 font-mono text-tinta">
              {comandoTunel}
            </code>
          </div>
        ) : (
          <Alerta tono="aviso">
            Falta preparar el servidor una vez: en el servidor corre{' '}
            <code className="font-mono">bash infra/activar-internet-casa.sh</code> y luego{' '}
            <code className="font-mono">bash infra/actualizar.sh</code>.
          </Alerta>
        ))}
      {salida === 'pc' && children}
      {prueba &&
        (prueba.ok ? (
          <p className="text-xs text-exito" aria-live="polite">
            Sale con la IP {prueba.ip ?? '?'}
            {prueba.pais ? ` (${prueba.pais.toUpperCase()})` : ''}.
          </p>
        ) : (
          <Alerta tono="peligro">{prueba.error}</Alerta>
        ))}
      <ErrorGeneral error={error} />
    </fieldset>
  );
}
