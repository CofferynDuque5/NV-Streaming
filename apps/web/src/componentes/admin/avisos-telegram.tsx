'use client';

import { conectarTelegramSchema, type PanelTelegram } from '@nv/shared';
import { ExternalLink } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton, clasesBoton } from '@/componentes/ui/boton';
import { Campo } from '@/componentes/ui/campo';
import { Insignia } from '@/componentes/ui/insignia';
import { Interruptor } from '@/componentes/ui/interruptor';
import { Casilla } from '@/componentes/ui/selector';
import { CabeceraTarjeta, Tarjeta } from '@/componentes/ui/tarjeta';
import { ErrorGeneral, useAccion } from './piezas';

/** Conectar el bot de Telegram de la empresa y elegir qué avisos salen por él. */
export function AvisosTelegram({ panel, editable }: { panel: PanelTelegram; editable: boolean }) {
  if (!panel.bot) return <ConectarBot editable={editable} />;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <AjustesAvisos panel={panel} editable={editable} />
      <aside className="grid min-w-0 gap-6" aria-label="Estado del bot">
        <BotConectado panel={panel} bot={panel.bot} editable={editable} />
      </aside>
    </div>
  );
}

const PASOS = [
  <>
    Abre{' '}
    <a
      href="https://t.me/BotFather"
      target="_blank"
      rel="noreferrer"
      className="font-medium text-marca hover:underline"
    >
      @BotFather
    </a>{' '}
    en Telegram y escribe <code className="font-mono">/newbot</code>.
  </>,
  <>Ponle un nombre y un usuario que termine en «bot», por ejemplo «NVStreamingBot».</>,
  <>Copia el token que te da y pégalo aquí. No uses un bot que ya tengas en otro programa.</>,
];

function ConectarBot({ editable }: { editable: boolean }) {
  const [token, setToken] = useState('');
  const { cargando, error, campos, ejecutar, limpiar } = useAccion();
  const revision = conectarTelegramSchema.safeParse({ token });
  const aviso = token && !revision.success ? revision.error.issues[0]?.message : undefined;

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!revision.success) return;
    await ejecutar('POST', '/telegram/conexion', revision.data);
  }

  return (
    <Tarjeta className="max-w-2xl">
      <CabeceraTarjeta
        titulo="Conecta tu bot de Telegram"
        descripcion="Es gratis. Desde este bot salen los avisos y se responden los chats."
      />
      <form
        onSubmit={enviar}
        noValidate
        className="grid gap-5 p-5 sm:p-6"
        aria-label="Conectar el bot de Telegram"
      >
        <ol className="grid list-decimal gap-2 pl-5 text-sm text-tinta-suave">
          {PASOS.map((paso, i) => (
            <li key={i}>{paso}</li>
          ))}
        </ol>
        {editable ? (
          <>
            <Campo
              etiqueta="Token del bot"
              name="token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              error={aviso ?? campos.token}
              ayuda="Se guarda cifrado y no se vuelve a mostrar. No lo compartas con nadie."
              onChange={(e) => {
                setToken(e.currentTarget.value);
                limpiar();
              }}
            />
            <ErrorGeneral error={error} />
            <div>
              <Boton type="submit" cargando={cargando} disabled={!revision.success}>
                Conectar
              </Boton>
            </div>
          </>
        ) : (
          <Alerta tono="aviso">Solo quien configura las automatizaciones puede conectarlo.</Alerta>
        )}
      </form>
    </Tarjeta>
  );
}

function AjustesAvisos({ panel, editable }: { panel: PanelTelegram; editable: boolean }) {
  const [activo, setActivo] = useState(panel.activo);
  const [avisos, setAvisos] = useState(() =>
    panel.avisos.filter((x) => x.telegram).map((x) => x.tipo),
  );
  const [guardado, setGuardado] = useState(false);
  const { cargando, error, ejecutar, limpiar } = useAccion();
  const tocar = () => {
    setGuardado(false);
    limpiar();
  };

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (await ejecutar('PUT', '/telegram', { activo, avisos })) setGuardado(true);
  }

  return (
    <Tarjeta className="min-w-0">
      <form onSubmit={enviar} noValidate aria-label="Avisos por Telegram">
        <div className="flex items-start justify-between gap-4 border-b border-borde p-5 sm:p-6">
          <div className="grid gap-1">
            <h2 id="titulo-telegram" className="font-semibold">
              Enviar avisos por Telegram
            </h2>
            <p className="text-sm text-tinta-suave">
              Apagado no sale ningún aviso por el bot. Los chats se siguen recibiendo.
            </p>
          </div>
          <Interruptor
            activo={activo}
            disabled={!editable}
            onCambiar={(v) => {
              setActivo(v);
              tocar();
            }}
            aria-labelledby="titulo-telegram"
          />
        </div>
        <div className="grid gap-6 p-5 sm:p-6">
          <fieldset className="grid gap-3" disabled={!editable}>
            <legend className="mb-3 text-sm font-semibold">Qué avisos salen por Telegram</legend>
            {panel.avisos.map((x) => (
              <Casilla
                key={x.tipo}
                name="avisos"
                value={x.tipo}
                checked={avisos.includes(x.tipo)}
                onChange={(e) => {
                  const marcado = e.currentTarget.checked;
                  setAvisos((prev) =>
                    marcado ? [...prev, x.tipo] : prev.filter((t) => t !== x.tipo),
                  );
                  tocar();
                }}
                etiqueta={
                  <span className="inline-flex flex-wrap items-center gap-2">
                    {x.nombre}
                    {!x.activa && <Insignia tono="neutro">Pausada</Insignia>}
                  </span>
                }
              />
            ))}
            <p className="text-xs text-tinta-tenue">
              Los que están en pausa no salen hasta que los enciendas en Automatizaciones.
            </p>
          </fieldset>
          {editable && (
            <>
              <ErrorGeneral error={error} />
              {guardado && <Alerta tono="exito">Cambios guardados.</Alerta>}
              <div>
                <Boton type="submit" cargando={cargando}>
                  Guardar cambios
                </Boton>
              </div>
            </>
          )}
        </div>
      </form>
    </Tarjeta>
  );
}

function BotConectado({
  panel,
  bot,
  editable,
}: {
  panel: PanelTelegram;
  bot: NonNullable<PanelTelegram['bot']>;
  editable: boolean;
}) {
  const [confirmando, setConfirmando] = useState(false);
  const { cargando, error, ejecutar } = useAccion();
  const { clientes, clientesActivos, revendedores } = panel.vinculados;
  return (
    <>
      <Tarjeta>
        <CabeceraTarjeta
          titulo={bot.nombre}
          descripcion={`@${bot.usuario}`}
          accion={
            <Insignia tono={panel.escuchando ? 'exito' : 'aviso'}>
              {panel.escuchando ? 'Conectado' : 'Sin conexión'}
            </Insignia>
          }
        />
        <div className="grid gap-4 p-5">
          {panel.error && <Alerta tono="aviso">{panel.error}</Alerta>}
          <dl className="grid grid-cols-2 gap-4 text-sm">
            {(
              [
                ['Clientes vinculados', `${clientes} de ${clientesActivos}`],
                ['Revendedores', revendedores],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="grid gap-0.5">
                <dt className="text-xs text-tinta-tenue">{k}</dt>
                <dd className="font-titulo text-base font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <a
            href={bot.enlace}
            target="_blank"
            rel="noreferrer"
            className={clasesBoton('secundario', 'sm')}
          >
            <ExternalLink className="size-4" aria-hidden="true" /> Abrir el bot
          </a>
          {editable &&
            (confirmando ? (
              <div className="grid gap-3 border-t border-borde pt-4">
                <p className="text-sm">
                  Dejan de salir avisos y de llegar chats. Las personas ya vinculadas se conservan
                  si vuelves a conectar el mismo bot.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Boton
                    variante="peligro"
                    tamano="sm"
                    cargando={cargando}
                    onClick={() => void ejecutar('DELETE', '/telegram/conexion')}
                  >
                    Sí, desconectar
                  </Boton>
                  <Boton variante="fantasma" tamano="sm" onClick={() => setConfirmando(false)}>
                    No
                  </Boton>
                </div>
              </div>
            ) : (
              <Boton variante="fantasma" tamano="sm" onClick={() => setConfirmando(true)}>
                Desconectar
              </Boton>
            ))}
          <ErrorGeneral error={error} />
        </div>
      </Tarjeta>
      <Alerta tono="info" titulo="Cada persona se vincula sola">
        Un bot no puede escribir primero. Cada cliente o revendedor lo vincula desde «Perfil y
        seguridad», o le envías su enlace desde su ficha.
      </Alerta>
    </>
  );
}
