'use client';

import type { ProxySpotifyPublico, PruebaProxySpotify } from '@nv/shared';
import { Globe } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { clasesEntrada } from '@/componentes/ui/clases';
import { Insignia } from '@/componentes/ui/insignia';
import { formatearFechaHora } from '@/lib/formato';
import { ErrorGeneral, useAccion } from './piezas';

const PAISES: { valor: string; nombre: string }[] = [
  { valor: '', nombre: 'Cualquiera' },
  { valor: 'in', nombre: 'India' },
  { valor: 've', nombre: 'Venezuela' },
  { valor: 'co', nombre: 'Colombia' },
  { valor: 'us', nombre: 'Estados Unidos' },
  { valor: 'mx', nombre: 'México' },
  { valor: 'br', nombre: 'Brasil' },
  { valor: 'es', nombre: 'España' },
];

/**
 * Proxy residencial por el que sale el robot de Spotify, guardado desde el panel
 * (cifrado). Sin él, Spotify pone captcha a los inicios de sesión desde el servidor.
 */
export function ProxySpotify({ inicial }: { inicial: ProxySpotifyPublico }) {
  const { ejecutar, cargando, error } = useAccion();
  const [datos, setDatos] = useState(inicial);
  const [editando, setEditando] = useState(inicial.origen === null);
  const [proxy, setProxy] = useState('');
  const [pais, setPais] = useState(inicial.pais ?? '');
  const [prueba, setPrueba] = useState<PruebaProxySpotify | null>(null);

  async function guardar(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const r = await ejecutar<ProxySpotifyPublico>('PUT', '/codigos/spotify/proxy', {
      ...(proxy.trim() ? { proxy: proxy.trim() } : {}),
      pais,
    });
    if (!r) return;
    setDatos(r.datos);
    setProxy('');
    setEditando(false);
    setPrueba(null);
  }

  async function probar() {
    setPrueba(null);
    const r = await ejecutar<PruebaProxySpotify>('POST', '/codigos/spotify/proxy/probar');
    if (r) setPrueba(r.datos);
  }

  async function quitar() {
    const r = await ejecutar<ProxySpotifyPublico>('DELETE', '/codigos/spotify/proxy');
    if (!r) return;
    setDatos(r.datos);
    setPrueba(null);
    setEditando(r.datos.origen === null);
  }

  return (
    <section className="grid gap-3" aria-labelledby="titulo-proxy-spotify">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="titulo-proxy-spotify" className="flex items-center gap-2 font-semibold">
          <Globe className="size-4 text-cian" aria-hidden="true" /> Proxy del robot
        </h2>
        {datos.origen === 'panel' ? (
          <Insignia tono="exito">Guardado en el panel</Insignia>
        ) : datos.origen === 'servidor' ? (
          <Insignia tono="neutro">Del archivo del servidor</Insignia>
        ) : (
          <Insignia tono="aviso">Sin proxy</Insignia>
        )}
      </div>
      <p className="text-sm text-tinta-suave">
        Spotify pone captcha si el robot entra desde la IP del servidor. Con un proxy residencial
        (DataImpulse, IPRoyal…) sale por una IP de casa. La clave se guarda cifrada y no se vuelve a
        mostrar.
      </p>

      {datos.origen && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="font-mono">{datos.pista}</span>
          {datos.pais && <span className="text-tinta-suave">País: {datos.pais.toUpperCase()}</span>}
          {datos.actualizadoEn && (
            <span className="text-xs text-tinta-tenue">
              Cambiado {formatearFechaHora(datos.actualizadoEn)}
            </span>
          )}
        </div>
      )}

      {editando ? (
        <form onSubmit={(ev) => void guardar(ev)} className="grid max-w-xl gap-3">
          <label className="grid gap-1 text-sm">
            <span className="font-medium">
              Dirección del proxy{datos.origen ? ' (vacío = dejar la actual)' : ''}
            </span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              className={clasesEntrada}
              placeholder="http://usuario:clave@gw.dataimpulse.com:10000"
              value={proxy}
              onChange={(ev) => setProxy(ev.target.value)}
            />
            <span className="text-xs text-tinta-tenue">
              También sirve como lo copia el panel del proxy: host:puerto:usuario:clave. En
              DataImpulse usa un puerto de 10000 en adelante (mantiene la misma IP); el 823 cambia
              de IP a cada rato y Spotify corta el inicio de sesión.
            </span>
          </label>
          <label className="grid max-w-xs gap-1 text-sm">
            <span className="font-medium">País de la IP</span>
            <select
              className={clasesEntrada}
              value={pais}
              onChange={(ev) => setPais(ev.target.value)}
            >
              {PAISES.map((p) => (
                <option key={p.valor} value={p.valor}>
                  {p.nombre}
                </option>
              ))}
            </select>
            <span className="text-xs text-tinta-tenue">
              El de tus cuentas de Spotify. En DataImpulse e IPRoyal se agrega solo a la dirección.
            </span>
          </label>
          <ErrorGeneral error={error} />
          <div className="flex flex-wrap gap-2">
            <Boton type="submit" cargando={cargando}>
              Guardar proxy
            </Boton>
            {datos.origen && (
              <Boton variante="fantasma" onClick={() => setEditando(false)} disabled={cargando}>
                Cancelar
              </Boton>
            )}
          </div>
        </form>
      ) : (
        <>
          <ErrorGeneral error={error} />
          <div className="flex flex-wrap gap-2">
            <Boton variante="secundario" cargando={cargando} onClick={() => void probar()}>
              Probar proxy
            </Boton>
            <Boton variante="fantasma" onClick={() => setEditando(true)} disabled={cargando}>
              Cambiar
            </Boton>
            {datos.origen === 'panel' && (
              <Boton variante="fantasma" onClick={() => void quitar()} disabled={cargando}>
                Quitar
              </Boton>
            )}
          </div>
        </>
      )}

      {prueba &&
        (prueba.ok ? (
          <Alerta tono="exito">
            El robot sale con la IP {prueba.ip ?? '(desconocida)'}
            {prueba.pais ? ` de ${prueba.pais.toUpperCase()}` : ''}.
          </Alerta>
        ) : (
          <Alerta tono="peligro">{prueba.error}</Alerta>
        ))}
    </section>
  );
}
