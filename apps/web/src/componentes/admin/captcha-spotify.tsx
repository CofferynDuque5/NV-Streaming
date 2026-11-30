'use client';

import type { CaptchaSpotifyVista, TeclaCaptchaSpotify } from '@nv/shared';
import { ShieldAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { clasesEntrada } from '@/componentes/ui/clases';
import { llamarApi } from '@/lib/api-cliente';

/** Cada cuánto se pide una imagen nueva de lo que ve el robot. */
const REFRESCO_MS = 1_500;

/**
 * Lo que ve el robot cuando Spotify pidió un captcha. Haz clic en la imagen como si
 * fuera la pantalla: el clic llega a la página del servidor. Al resolverse, el robot
 * sigue solo con la revisión.
 */
export function CaptchaSpotify({ cuentaId, pista }: { cuentaId: string; pista: string }) {
  const router = useRouter();
  const [vista, setVista] = useState<CaptchaSpotifyVista | null>(null);
  const [terminado, setTerminado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [texto, setTexto] = useState('');
  const [minutos, setMinutos] = useState<number | null>(null);
  const ocupado = useRef(false);
  const base = `/codigos/spotify/${cuentaId}/captcha`;

  const recibir = useCallback(
    (r: Awaited<ReturnType<typeof llamarApi<CaptchaSpotifyVista>>>) => {
      if (r.ok) {
        setVista(r.datos);
        setMinutos(
          Math.max(0, Math.ceil((new Date(r.datos.venceEn).getTime() - Date.now()) / 60_000)),
        );
        setError(null);
      } else if (r.error.codigo === 'SIN_CAPTCHA') {
        // Ya no hay captcha: se resolvió o se acabó el tiempo.
        setTerminado(true);
        router.refresh();
      } else if (r.error.codigo !== 'CAPTCHA_CARGANDO') {
        setError(r.error.mensaje);
      }
    },
    [router],
  );

  useEffect(() => {
    if (terminado) return;
    let vivo = true;
    const mirar = async () => {
      if (ocupado.current) return;
      ocupado.current = true;
      const r = await llamarApi<CaptchaSpotifyVista>('GET', base);
      ocupado.current = false;
      if (vivo) recibir(r);
    };
    void mirar();
    const t = setInterval(() => void mirar(), REFRESCO_MS);
    return () => {
      vivo = false;
      clearInterval(t);
    };
  }, [base, recibir, terminado]);

  async function enviar(ruta: string, cuerpo: unknown) {
    ocupado.current = true;
    const r = await llamarApi<CaptchaSpotifyVista>('POST', `${base}/${ruta}`, cuerpo);
    ocupado.current = false;
    recibir(r);
  }

  function clic(ev: MouseEvent<HTMLImageElement>) {
    if (!vista) return;
    const caja = ev.currentTarget.getBoundingClientRect();
    const x = Math.round(((ev.clientX - caja.left) / caja.width) * vista.ancho);
    const y = Math.round(((ev.clientY - caja.top) / caja.height) * vista.alto);
    void enviar('clic', { x, y });
  }

  function escribir(ev: FormEvent) {
    ev.preventDefault();
    if (!texto) return;
    const t = texto;
    setTexto('');
    void enviar('teclas', { texto: t });
  }

  const tecla = (t: TeclaCaptchaSpotify) => void enviar('teclas', { tecla: t });

  if (terminado) return null;

  return (
    <section
      aria-label={`Captcha de ${pista}`}
      className="grid gap-3 rounded-2xl border border-aviso/40 bg-aviso-suave p-4"
    >
      <h3 className="flex items-center gap-2 text-sm font-semibold text-tinta">
        <ShieldAlert className="size-4 text-aviso" aria-hidden="true" />
        Spotify pidió un captcha en {pista}
      </h3>
      <p className="text-xs text-tinta-suave">
        Resuélvelo aquí como si fuera la pantalla: haz clic en las casillas o imágenes y en
        «Verificar» o «Continuar». Cuando pase, el robot sigue solo.
        {minutos !== null && ` Te quedan unos ${minutos} min.`}
      </p>
      {vista ? (
        <img
          src={vista.imagen}
          alt="Lo que ve el robot en Spotify"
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
            placeholder="Escribir en el captcha"
            autoComplete="off"
            spellCheck={false}
            value={texto}
            onChange={(ev) => setTexto(ev.target.value)}
          />
          <Boton type="submit" tamano="sm" variante="secundario" disabled={!texto}>
            Escribir
          </Boton>
        </form>
        <Boton tamano="sm" variante="fantasma" onClick={() => tecla('Enter')}>
          Enter
        </Boton>
        <Boton tamano="sm" variante="fantasma" onClick={() => tecla('Backspace')}>
          Borrar
        </Boton>
        <Boton tamano="sm" variante="fantasma" onClick={() => void enviar('rueda', { dy: 300 })}>
          Bajar
        </Boton>
        <Boton tamano="sm" variante="fantasma" onClick={() => void enviar('rueda', { dy: -300 })}>
          Subir
        </Boton>
      </div>
      {error && <Alerta tono="peligro">{error}</Alerta>}
    </section>
  );
}
