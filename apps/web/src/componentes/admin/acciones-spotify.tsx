'use client';

import type { AccionSpotifyPublica, TipoAccionSpotify } from '@nv/shared';
import { type FormEvent, useState } from 'react';
import { Boton } from '@/componentes/ui/boton';
import { clasesEntrada } from '@/componentes/ui/clases';
import { Insignia } from '@/componentes/ui/insignia';
import { formatearFechaHora } from '@/lib/formato';
import { ErrorGeneral, useAccion } from './piezas';

const NOMBRE: Record<TipoAccionSpotify, string> = {
  cerrar_sesiones: 'Cerrar sesión en todos los dispositivos',
  quitar_apps: 'Desconectar apps',
  cambiar_clave: 'Cambiar contraseña',
};

const AVISO: Record<TipoAccionSpotify, string> = {
  cerrar_sesiones:
    'Saca la cuenta de todos los teléfonos, TV y PC donde esté abierta, también la sesión que guarda el robot. Los clientes tendrán que volver a entrar.',
  quitar_apps:
    'Quita el acceso de todas las apps conectadas a la cuenta (Shazam, Discord, juegos y demás).',
  cambiar_clave:
    'Cambia la contraseña en Spotify. Si Spotify la confirma, se guarda cifrada en la cuenta y se avisa a los clientes que la usan.',
};

/** Sin letras ni números que se confundan (l, 1, O, 0). */
const LETRAS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generarClave(largo = 14): string {
  const azar = new Uint32Array(largo);
  crypto.getRandomValues(azar);
  return Array.from(azar, (n) => LETRAS[n % LETRAS.length]).join('');
}

export const ACCION_ACTIVA = ['en_cola', 'haciendo', 'captcha'];

function EstadoAccion({ a }: { a: AccionSpotifyPublica }) {
  const nombre = NOMBRE[a.tipo];
  const tono =
    a.estado === 'lista'
      ? 'exito'
      : a.estado === 'error' || a.estado === 'captcha'
        ? 'peligro'
        : 'aviso';
  const texto =
    a.estado === 'en_cola'
      ? 'En cola'
      : a.estado === 'haciendo'
        ? 'Haciendo…'
        : a.estado === 'captcha'
          ? 'Esperando captcha (arriba)'
          : a.estado === 'lista'
            ? 'Hecho'
            : 'No se pudo';
  return (
    <span className="grid gap-0.5 text-xs">
      <span className="flex flex-wrap items-center gap-1">
        <span className="text-tinta-suave">{nombre}:</span>
        <Insignia tono={tono}>{texto}</Insignia>
      </span>
      {a.resultado && (
        <span className={a.estado === 'error' ? 'text-peligro' : 'text-tinta-tenue'}>
          {a.resultado}
        </span>
      )}
      <span className="text-tinta-tenue">{formatearFechaHora(a.actualizadoEn)}</span>
    </span>
  );
}

/** Botones para que el robot cierre sesiones, quite apps o cambie la clave de una cuenta. */
export function AccionesSpotify({
  cuentaId,
  pista,
  accion,
  ocupada,
}: {
  cuentaId: string;
  pista: string;
  accion: AccionSpotifyPublica | null;
  /** La cuenta se está revisando o ya tiene una acción en curso. */
  ocupada: boolean;
}) {
  const { cargando, error, ejecutar } = useAccion();
  const [eligiendo, setEligiendo] = useState<TipoAccionSpotify | null>(null);
  const [clave, setClave] = useState('');
  const [ver, setVer] = useState(false);

  function cerrar() {
    setEligiendo(null);
    setClave('');
    setVer(false);
  }

  async function confirmar(ev: FormEvent) {
    ev.preventDefault();
    if (!eligiendo) return;
    const cuerpo =
      eligiendo === 'cambiar_clave' ? { tipo: eligiendo, claveNueva: clave } : { tipo: eligiendo };
    const r = await ejecutar('POST', `/codigos/spotify/${cuentaId}/accion`, cuerpo);
    if (r) cerrar();
  }

  async function aplicarClave(id: string) {
    await ejecutar('POST', `/codigos/spotify/acciones/${id}/aplicar-clave`);
  }

  const claveValida = clave.length >= 10 && !/\s/.test(clave);

  return (
    <div className="mt-2 grid gap-2">
      {accion && <EstadoAccion a={accion} />}
      {accion?.claveSinConfirmar && (
        <div className="grid max-w-sm gap-1 rounded-xl bg-aviso-suave p-2 text-xs text-tinta-suave">
          <span>
            Spotify no confirmó el cambio. Entra a la cuenta con la clave nueva: si funciona, pásala
            a la web. La clave nueva está guardada cifrada aparte.
          </span>
          <Boton
            tamano="sm"
            variante="secundario"
            cargando={cargando}
            onClick={() => void aplicarClave(accion.id)}
          >
            Usar la clave nueva
          </Boton>
        </div>
      )}
      {!ocupada && !eligiendo && (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {(Object.keys(NOMBRE) as TipoAccionSpotify[]).map((t) => (
            <button
              key={t}
              type="button"
              className="text-xs text-marca hover:underline"
              onClick={() => {
                setEligiendo(t);
                if (t === 'cambiar_clave') setClave(generarClave());
              }}
            >
              {NOMBRE[t]}
            </button>
          ))}
        </div>
      )}
      {eligiendo && (
        <form
          onSubmit={(ev) => void confirmar(ev)}
          className="grid max-w-sm gap-2 rounded-xl bg-white/[0.03] p-3"
        >
          <p className="text-xs font-semibold text-tinta">
            {NOMBRE[eligiendo]} en {pista}
          </p>
          <p className="text-xs text-tinta-suave">{AVISO[eligiendo]}</p>
          {eligiendo === 'cambiar_clave' && (
            <div className="grid gap-1">
              <div className="flex gap-2">
                <input
                  type={ver ? 'text' : 'password'}
                  autoComplete="new-password"
                  spellCheck={false}
                  aria-label={`Contraseña nueva de ${pista}`}
                  placeholder="Contraseña nueva"
                  className={clasesEntrada}
                  value={clave}
                  onChange={(ev) => setClave(ev.target.value)}
                />
                <Boton type="button" tamano="sm" variante="fantasma" onClick={() => setVer(!ver)}>
                  {ver ? 'Ocultar' : 'Ver'}
                </Boton>
                <Boton
                  type="button"
                  tamano="sm"
                  variante="fantasma"
                  onClick={() => setClave(generarClave())}
                >
                  Generar
                </Boton>
              </div>
              <span className="text-xs text-tinta-tenue">
                Al menos 10 caracteres, sin espacios.
              </span>
            </div>
          )}
          <ErrorGeneral error={error} />
          <div className="flex gap-2">
            <Boton
              type="submit"
              tamano="sm"
              cargando={cargando}
              disabled={eligiendo === 'cambiar_clave' && !claveValida}
            >
              Sí, hacerlo
            </Boton>
            <Boton type="button" tamano="sm" variante="fantasma" onClick={cerrar}>
              Cancelar
            </Boton>
          </div>
        </form>
      )}
      {!eligiendo && <ErrorGeneral error={error} />}
    </div>
  );
}
