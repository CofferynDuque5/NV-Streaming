'use client';

import type { GestoAyuda, PantallaAyuda } from '@nv/shared';
import { Eye, Hand } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { clasesEntrada } from '@/componentes/ui/clases';
import { llamarApi } from '@/lib/api-cliente';

/** Cada cuánto se pide una imagen nueva de lo que ve el robot. */
const REFRESCO_MS = 1_500;

/**
 * Pantalla en vivo del robot. Mientras trabaja solo, se ve lo que hace y se puede
 * «Tomar el control». Cuando pide ayuda (un captcha, un paso que no reconoce) o se le
 * tomó el control, haz clic en la imagen como si fuera la pantalla, escribe o pulsa
 * teclas, y pulsa «Listo, sigue». Lo que pulses cuando no encontraba un paso lo recuerda.
 */
export function AyudaEnVivo({ tareaId, titulo }: { tareaId: string; titulo: string }) {
  const router = useRouter();
  const [vista, setVista] = useState<PantallaAyuda | null>(null);
  // Sin pantalla por ahora (el robot aún no abre el navegador, o ya terminó): no se
  // muestra nada, pero se sigue mirando hasta que la lista quite esta tarea.
  const [oculto, setOculto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [texto, setTexto] = useState('');
  const [minutos, setMinutos] = useState<number | null>(null);
  const ocupado = useRef(false);
  const ruta = `/gestion-automatica/tareas/${tareaId}/pantalla`;

  const recibir = useCallback(
    (r: Awaited<ReturnType<typeof llamarApi<PantallaAyuda | null>>>) => {
      if (r.ok) {
        if (!r.datos) {
          // «Listo» o «Cancelar»: el robot sigue (o se detiene); se sigue mirando.
          setVista(null);
          router.refresh();
          return;
        }
        setOculto(false);
        setVista(r.datos);
        const vence = r.datos.venceEn;
        setMinutos(
          vence ? Math.max(0, Math.ceil((new Date(vence).getTime() - Date.now()) / 60_000)) : null,
        );
        setError(null);
      } else if (r.error.codigo === 'SIN_AYUDA') {
        // El robot terminó, aún no abre el navegador o ya siguió solo.
        setOculto((antes) => {
          if (!antes) router.refresh();
          return true;
        });
        setVista(null);
      } else if (r.error.codigo !== 'PANTALLA_CARGANDO') {
        setError(r.error.mensaje);
      }
    },
    [router],
  );

  useEffect(() => {
    let vivo = true;
    const mirar = async () => {
      if (ocupado.current) return;
      ocupado.current = true;
      const r = await llamarApi<PantallaAyuda>('GET', ruta);
      ocupado.current = false;
      if (vivo) recibir(r);
    };
    void mirar();
    const t = setInterval(() => void mirar(), REFRESCO_MS);
    return () => {
      vivo = false;
      clearInterval(t);
    };
  }, [ruta, recibir]);

  async function enviar(g: GestoAyuda) {
    ocupado.current = true;
    const r = await llamarApi<PantallaAyuda | null>('POST', ruta, g);
    ocupado.current = false;
    recibir(r);
  }

  function clic(ev: MouseEvent<HTMLImageElement>) {
    if (!vista?.esperando) return;
    const caja = ev.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (ev.clientX - caja.left) / caja.width));
    const y = Math.min(1, Math.max(0, (ev.clientY - caja.top) / caja.height));
    void enviar({ tipo: 'clic', x, y });
  }

  function escribir(ev: FormEvent) {
    ev.preventDefault();
    if (!texto) return;
    const t = texto;
    setTexto('');
    void enviar({ tipo: 'texto', texto: t });
  }

  if (oculto && !vista) return null;

  if (vista && !vista.esperando) {
    return (
      <section
        aria-label={titulo}
        className="grid gap-3 rounded-2xl border border-white/10 bg-superficie p-4"
      >
        <h3 className="flex items-center gap-2 text-sm font-semibold text-tinta">
          <Eye className="size-4 text-marca" aria-hidden="true" />
          {titulo}
        </h3>
        <p className="text-xs text-tinta-suave" aria-live="polite">
          Ahora: {vista.mensaje}
        </p>
        {vista.salida && <p className="text-xs text-tinta-tenue">{vista.salida}.</p>}
        <img
          src={vista.imagen}
          alt="Lo que está haciendo el robot"
          width={vista.ancho}
          height={vista.alto}
          className="h-auto w-full max-w-4xl rounded-lg border border-white/10"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Boton
            tamano="sm"
            variante="secundario"
            disabled={!!vista.controlPedido}
            onClick={() => void enviar({ tipo: 'tomar' })}
          >
            {vista.controlPedido ? 'Deteniendo al robot…' : 'Tomar el control'}
          </Boton>
          <span className="text-xs text-tinta-tenue">
            Si va mal, toma el control y hazlo tú. Lo que pulses cuando busca un botón lo recordará
            la próxima vez.
          </span>
        </div>
        {error && <Alerta tono="peligro">{error}</Alerta>}
      </section>
    );
  }

  return (
    <section
      aria-label={titulo}
      className="grid gap-3 rounded-2xl border border-aviso/40 bg-aviso-suave p-4"
    >
      <h3 className="flex items-center gap-2 text-sm font-semibold text-tinta">
        <Hand className="size-4 text-aviso" aria-hidden="true" />
        {titulo}
      </h3>
      <p className="text-xs text-tinta-suave">
        {vista?.mensaje ?? 'El robot necesita que lo ayudes.'} Haz clic en la imagen como si fuera
        la pantalla. Cuando termines, si el robot no sigue solo, pulsa «Listo, sigue».
        {minutos !== null && ` Te quedan unos ${minutos} min.`}
      </p>
      {vista?.salida && <p className="text-xs text-tinta-tenue">{vista.salida}.</p>}
      {vista ? (
        <img
          src={vista.imagen}
          alt="Lo que ve el robot"
          width={vista.ancho}
          height={vista.alto}
          onClick={clic}
          className="h-auto w-full max-w-4xl cursor-pointer rounded-lg border border-white/10"
        />
      ) : (
        <p className="text-xs text-tinta-tenue">Cargando lo que ve el robot…</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <form onSubmit={escribir} className="flex flex-wrap gap-2">
          <input
            className={`${clasesEntrada} max-w-xs`}
            placeholder="Escribir en la página"
            autoComplete="off"
            spellCheck={false}
            value={texto}
            onChange={(ev) => setTexto(ev.target.value)}
          />
          <Boton type="submit" tamano="sm" variante="secundario" disabled={!texto}>
            Escribir
          </Boton>
        </form>
        <Boton
          tamano="sm"
          variante="fantasma"
          onClick={() => void enviar({ tipo: 'tecla', tecla: 'Enter' })}
        >
          Enter
        </Boton>
        <Boton
          tamano="sm"
          variante="fantasma"
          onClick={() => void enviar({ tipo: 'tecla', tecla: 'Backspace' })}
        >
          Borrar
        </Boton>
        <Boton
          tamano="sm"
          variante="fantasma"
          onClick={() => void enviar({ tipo: 'tecla', tecla: 'Tab' })}
        >
          Tab
        </Boton>
        <Boton
          tamano="sm"
          variante="fantasma"
          onClick={() => void enviar({ tipo: 'rueda', dy: 300 })}
        >
          Bajar
        </Boton>
        <Boton
          tamano="sm"
          variante="fantasma"
          onClick={() => void enviar({ tipo: 'rueda', dy: -300 })}
        >
          Subir
        </Boton>
      </div>
      <div className="flex flex-wrap gap-2">
        <Boton tamano="sm" onClick={() => void enviar({ tipo: 'listo' })}>
          Listo, sigue
        </Boton>
        <Boton tamano="sm" variante="fantasma" onClick={() => void enviar({ tipo: 'cancelar' })}>
          Cancelar la tarea
        </Boton>
      </div>
      {error && <Alerta tono="peligro">{error}</Alerta>}
    </section>
  );
}
