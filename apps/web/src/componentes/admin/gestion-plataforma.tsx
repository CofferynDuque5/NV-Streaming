'use client';

import {
  type AprendizajeRobotPublico,
  type ComparacionPerfil,
  type CuentaRobotPublica,
  type ListaRobotPublica,
  NOMBRE_PLATAFORMA_ROBOT,
  NOMBRE_TAREA_ROBOT,
  type PedirTareaRobotEntrada,
  type SituacionPlataforma,
  type TareaRobotPublica,
  type TipoTareaRobot,
} from '@nv/shared';
import { RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { clasesEntrada } from '@/componentes/ui/clases';
import { Insignia } from '@/componentes/ui/insignia';
import { Celda, Cuerpo, Encabezados, Tabla } from '@/componentes/ui/tabla';
import { formatearDia, formatearFechaHora } from '@/lib/formato';
import { ErrorGeneral, useAccion } from './piezas';
import { RobotEnPc } from './robot-en-pc';

type Tono = 'neutro' | 'exito' | 'aviso' | 'peligro';

const SITUACION: Record<SituacionPlataforma, { texto: string; tono: Tono }> = {
  al_dia: { texto: 'Al día', tono: 'exito' },
  pago_fallido: { texto: 'Pago fallido', tono: 'peligro' },
  pausa: { texto: 'En pausa', tono: 'peligro' },
  caida: { texto: 'Sin suscripción (caída)', tono: 'peligro' },
  desconocida: { texto: 'No se reconoció', tono: 'aviso' },
};

const MALAS: SituacionPlataforma[] = ['pago_fallido', 'pausa', 'caida'];
const PENDIENTE = ['en_cola', 'trabajando', 'esperando_ayuda'];
const REFRESCO_MS = 5_000;

const COMPARACION: Record<ComparacionPerfil['resultado'], { texto: string; tono: Tono }> = {
  igual: { texto: 'Igual', tono: 'exito' },
  otro_nombre: { texto: 'Otro nombre', tono: 'aviso' },
  pin_distinto: { texto: 'PIN distinto', tono: 'aviso' },
  falta_en_web: { texto: 'Falta en la web', tono: 'peligro' },
  sobra_en_web: { texto: 'Sobra en la web', tono: 'aviso' },
};

const AVISO: Partial<Record<TipoTareaRobot, string>> = {
  revisar:
    'Entra a la cuenta y lee el vencimiento, el estado, el plan, los perfiles y los dispositivos. Si está al día, se actualiza la fecha de vencimiento en la web.',
  cambiar_clave:
    'Cambia la contraseña en la plataforma. Solo si la plataforma confirma el cambio, se guarda cifrada en la web y se avisa a los clientes de la cuenta.',
  cerrar_sesiones:
    'Saca la cuenta de todos los TV, teléfonos y PC donde esté abierta. Los clientes tendrán que volver a entrar.',
  crear_perfil: 'Crea un perfil nuevo en la plataforma.',
  editar_perfil:
    'Cambia el nombre del perfil en la plataforma. Si eliges el perfil del panel, también se cambia aquí y se avisa a su cliente.',
  borrar_perfil:
    'Borra el perfil en la plataforma, con su historial y su lista. No se puede deshacer allá. En el panel no se borra nada.',
  poner_pin:
    'Pone o cambia el PIN del perfil en la plataforma. Si eliges el perfil del panel, el PIN se guarda cifrado aquí y se avisa a su cliente.',
  quitar_pin:
    'Quita el PIN del perfil en la plataforma. Si eliges el perfil del panel, también se quita aquí y se avisa a su cliente.',
};

const ACCIONES: TipoTareaRobot[] = [
  'revisar',
  'cambiar_clave',
  'cerrar_sesiones',
  'crear_perfil',
  'editar_perfil',
  'borrar_perfil',
  'poner_pin',
  'quitar_pin',
  'recuperar_clave',
  'enviar_codigo',
];

const pendiente = (t: TareaRobotPublica) => PENDIENTE.includes(t.estado);

function EstadoTarea({ t }: { t: TareaRobotPublica }) {
  const [tono, texto]: [Tono, string] =
    t.estado === 'en_cola'
      ? ['neutro', 'En cola']
      : t.estado === 'trabajando'
        ? ['aviso', 'Trabajando…']
        : t.estado === 'esperando_ayuda'
          ? ['peligro', 'Espera tu ayuda (arriba)']
          : t.estado === 'lista'
            ? ['exito', 'Hecho']
            : t.estado === 'cancelada'
              ? ['neutro', 'Cancelada']
              : ['peligro', 'No se pudo'];
  return <Insignia tono={tono}>{texto}</Insignia>;
}

/** Lo que vio el robot en la página donde se detuvo (para ajustar el robot). */
function LoQueVio({ t }: { t: TareaRobotPublica }) {
  const d = t.diagnostico;
  if (!d) return null;
  return (
    <details className="text-xs text-tinta-tenue">
      <summary className="cursor-pointer">Lo que vio</summary>
      <p className="mt-1 break-all">
        Paso: {d.paso} · {d.url}
      </p>
      {d.textos.length > 0 && (
        <ul className="mt-1 list-disc pl-4">
          {d.textos.slice(0, 12).map((x, i) => (
            <li key={`${i}-${x}`}>{x}</li>
          ))}
        </ul>
      )}
    </details>
  );
}

function Historial({
  tareas,
  alCancelar,
  cancelando,
}: {
  tareas: TareaRobotPublica[];
  alCancelar: (id: string) => void;
  cancelando: boolean;
}) {
  if (!tareas.length) return <p className="text-xs text-tinta-tenue">Sin tareas todavía.</p>;
  return (
    <ul className="grid gap-2">
      {tareas.map((t) => (
        <li key={t.id} className="grid gap-0.5 text-xs">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-tinta">{NOMBRE_TAREA_ROBOT[t.tipo]}</span>
            {t.detalle && <span className="text-tinta-suave">· {t.detalle}</span>}
            <EstadoTarea t={t} />
            {t.estado === 'en_cola' && (
              <button
                type="button"
                className="text-marca hover:underline disabled:opacity-50"
                disabled={cancelando}
                onClick={() => alCancelar(t.id)}
              >
                Cancelar
              </button>
            )}
          </span>
          {t.mensaje && (
            <span className={t.estado === 'error' ? 'text-peligro' : 'text-tinta-suave'}>
              {t.mensaje}
            </span>
          )}
          {t.fechaAplicada && (
            <span className="text-exito">
              Fecha de vencimiento actualizada
              {t.fechaAnterior ? ` (antes ${formatearDia(t.fechaAnterior)})` : ''}
            </span>
          )}
          <span className="text-tinta-tenue">
            {formatearFechaHora(t.terminadaEn ?? t.creadaEn)}
          </span>
          <LoQueVio t={t} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Lo que dejó la última revisión de cada cuenta, para leerlo de una vez al terminar
 * «Revisar todas»: activas (plan, vencimiento, miembros), caídas, y las fechas que se
 * actualizaron en la web.
 */
function ResumenRevision({ cuentas }: { cuentas: CuentaRobotPublica[] }) {
  const revisadas = cuentas
    .filter((c) => c.ultimaRevision?.lectura)
    .sort(
      (a, b) =>
        Date.parse(b.ultimaRevision!.terminadaEn ?? b.ultimaRevision!.creadaEn) -
        Date.parse(a.ultimaRevision!.terminadaEn ?? a.ultimaRevision!.creadaEn),
    );
  if (!revisadas.length) return null;
  const caidas = revisadas.filter((c) => MALAS.includes(c.ultimaRevision!.lectura!.situacion));
  const activas = revisadas.filter((c) => c.ultimaRevision!.lectura!.situacion === 'al_dia');
  const fechas = revisadas.filter((c) => c.ultimaRevision!.fechaAplicada);
  return (
    <details className="rounded-xl border border-borde bg-superficie p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Resultado de la última revisión: {activas.length} activa{activas.length === 1 ? '' : 's'},{' '}
        {caidas.length} caída{caidas.length === 1 ? '' : 's'}, {fechas.length} fecha
        {fechas.length === 1 ? '' : 's'} actualizada{fechas.length === 1 ? '' : 's'} en la web
      </summary>
      <ul className="mt-3 grid gap-2">
        {revisadas.map((c) => {
          const r = c.ultimaRevision!;
          const l = r.lectura!;
          const caida = MALAS.includes(l.situacion);
          return (
            <li key={c.cuentaId} className="grid gap-0.5 border-t border-borde pt-2">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{c.pista}</span>
                <Insignia tono={SITUACION[l.situacion].tono}>
                  {caida ? 'Caída' : SITUACION[l.situacion].texto}
                </Insignia>
                <span className="text-xs text-tinta-tenue">
                  {formatearFechaHora(r.terminadaEn ?? r.creadaEn)}
                </span>
              </span>
              {!caida && r.mensaje && <span className="text-xs text-tinta-suave">{r.mensaje}</span>}
              {r.fechaAplicada && l.vencimiento && (
                <span className="text-xs text-exito">
                  Vencimiento actualizado en la web:{' '}
                  {r.fechaAnterior ? formatearDia(r.fechaAnterior) : 'sin fecha'} →{' '}
                  {formatearDia(l.vencimiento)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function Revision({ c }: { c: CuentaRobotPublica }) {
  const l = c.ultimaRevision?.lectura;
  if (!c.ultimaRevision || !l) return <span className="text-tinta-tenue">Sin revisar</span>;
  const s = SITUACION[l.situacion];
  return (
    <span className="grid gap-0.5">
      <Insignia tono={s.tono}>{s.texto}</Insignia>
      {l.plan && <span className="text-xs text-tinta-tenue">{l.plan}</span>}
      {l.dispositivos !== null && (
        <span className="text-xs text-tinta-tenue">
          {l.dispositivos} dispositivo{l.dispositivos === 1 ? '' : 's'}
        </span>
      )}
      <span className="text-xs text-tinta-tenue">
        {formatearFechaHora(c.ultimaRevision.terminadaEn ?? c.ultimaRevision.creadaEn)}
      </span>
    </span>
  );
}

function Vencimiento({ c, nombre }: { c: CuentaRobotPublica; nombre: string }) {
  const r = c.ultimaRevision;
  const visto = r?.lectura?.vencimiento ?? null;
  return (
    <span className="grid gap-0.5">
      <span>
        <span className="text-xs text-tinta-tenue">Web: </span>
        {c.facturaEn ? formatearDia(c.facturaEn) : 'Sin fecha'}
      </span>
      {visto && (
        <span>
          <span className="text-xs text-tinta-tenue">{nombre}: </span>
          {formatearDia(visto)}
        </span>
      )}
      {visto &&
        r &&
        !r.fechaAplicada &&
        visto !== c.facturaEn &&
        r.lectura?.situacion !== 'al_dia' && (
          <span className="text-xs text-peligro">No se cambió: la cuenta no está al día</span>
        )}
    </span>
  );
}

function Perfiles({ c }: { c: CuentaRobotPublica }) {
  if (!c.comparacion) {
    return (
      <span className="text-xs text-tinta-tenue">
        {c.perfilesPanel.length} en el panel · revisa para comparar
      </span>
    );
  }
  const distintos = c.comparacion.filter((x) => x.resultado !== 'igual').length;
  return distintos ? (
    <Insignia tono="aviso">
      {distintos} distinto{distintos === 1 ? '' : 's'}
    </Insignia>
  ) : (
    <Insignia tono="exito">En orden</Insignia>
  );
}

function Comparacion({ filas }: { filas: ComparacionPerfil[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[28rem] text-left text-xs">
        <thead className="text-tinta-tenue">
          <tr>
            <th className="py-1 pr-3 font-medium">#</th>
            <th className="py-1 pr-3 font-medium">En el panel</th>
            <th className="py-1 pr-3 font-medium">En la web</th>
            <th className="py-1 font-medium">Resultado</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => {
            const r = COMPARACION[f.resultado];
            return (
              <tr key={f.posicion} className="border-t border-white/5">
                <td className="py-1 pr-3 tabular-nums">{f.posicion}</td>
                <td className="py-1 pr-3">
                  {f.panel ? `${f.panel.nombre}${f.panel.conPin ? ' (con PIN)' : ''}` : '—'}
                </td>
                <td className="py-1 pr-3">
                  {f.web
                    ? `${f.web.nombre}${f.web.conPin === true ? ' (con PIN)' : f.web.conPin === false ? ' (sin PIN)' : ''}`
                    : '—'}
                </td>
                <td className="py-1">
                  <Insignia tono={r.tono}>{r.texto}</Insignia>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Formulario de una acción, con confirmación antes de mandarla al robot. */
function FormAccion({
  c,
  plataforma,
  tipo,
  alCerrar,
}: {
  c: CuentaRobotPublica;
  plataforma: string;
  tipo: TipoTareaRobot;
  alCerrar: () => void;
}) {
  const { cargando, error, ejecutar } = useAccion();
  const [clave, setClave] = useState('');
  const [ver, setVer] = useState(false);
  const [nombreWeb, setNombreWeb] = useState('');
  const [nombre, setNombre] = useState('');
  const [pin, setPin] = useState('');
  const [perfilId, setPerfilId] = useState('');
  const perfilesWeb = c.ultimaRevision?.lectura?.perfiles ?? [];
  const usaNombreWeb = ['editar_perfil', 'borrar_perfil', 'poner_pin', 'quitar_pin'].includes(tipo);
  const usaPanel = ['crear_perfil', 'editar_perfil', 'poner_pin', 'quitar_pin'].includes(tipo);

  // Al elegir el perfil de la web, se propone el del panel en la misma posición.
  function elegirWeb(valor: string) {
    setNombreWeb(valor);
    if (!usaPanel) return;
    const pos = perfilesWeb.findIndex((p) => p.nombre === valor);
    const enPanel = c.perfilesPanel.find((p) => p.numero === pos + 1);
    if (pos >= 0 && enPanel) setPerfilId(enPanel.perfilId);
  }

  function cuerpo(): PedirTareaRobotEntrada | null {
    const id = perfilId || undefined;
    switch (tipo) {
      case 'revisar':
      case 'cerrar_sesiones':
      case 'recuperar_clave':
      case 'enviar_codigo':
        return { tipo };
      case 'cambiar_clave':
        return clave ? { tipo, clave } : { tipo };
      case 'crear_perfil':
        return nombre.trim() ? { tipo, nombre: nombre.trim(), perfilId: id } : null;
      case 'editar_perfil':
        return nombreWeb && nombre.trim()
          ? { tipo, nombreWeb, nombre: nombre.trim(), perfilId: id }
          : null;
      case 'borrar_perfil':
        return nombreWeb ? { tipo, nombreWeb } : null;
      // Nombres opcionales, separados por coma (vacío: 2, 3, 4… según los que ya haya).
      case 'llenar_perfiles': {
        const nombres = nombre.split(',').map((x) => x.trim().slice(0, 30));
        return nombres.some((x) => x) ? { tipo, nombres: nombres.slice(0, 10) } : { tipo };
      }
      // Solo desde NV Cuentas (NV ACCESS).
      case 'cortar_cliente':
      case 'cerrar_dispositivos':
        return null;
      case 'poner_pin':
        return nombreWeb && /^\d{4}$/.test(pin) ? { tipo, nombreWeb, pin, perfilId: id } : null;
      case 'quitar_pin':
        return nombreWeb ? { tipo, nombreWeb, perfilId: id } : null;
    }
  }

  async function confirmar(ev: FormEvent) {
    ev.preventDefault();
    const b = cuerpo();
    if (!b) return;
    const r = await ejecutar(
      'POST',
      `/gestion-automatica/${plataforma}/cuentas/${c.cuentaId}/tareas`,
      b,
    );
    if (r) alCerrar();
  }

  const claveValida = !clave || (clave.length >= 8 && clave.length <= 64 && !/\s/.test(clave));

  return (
    <form
      onSubmit={(ev) => void confirmar(ev)}
      className="grid max-w-md gap-2 rounded-xl bg-white/[0.03] p-3"
    >
      <p className="text-xs font-semibold text-tinta">
        {NOMBRE_TAREA_ROBOT[tipo]} en {c.pista}
      </p>
      <p className="text-xs text-tinta-suave">{AVISO[tipo]}</p>

      {tipo === 'cambiar_clave' && (
        <div className="grid gap-1">
          <div className="flex gap-2">
            <input
              type={ver ? 'text' : 'password'}
              autoComplete="new-password"
              spellCheck={false}
              aria-label={`Contraseña nueva de ${c.pista}`}
              placeholder="Vacío: el robot inventa una segura"
              className={clasesEntrada}
              value={clave}
              onChange={(ev) => setClave(ev.target.value)}
            />
            <Boton type="button" tamano="sm" variante="fantasma" onClick={() => setVer(!ver)}>
              {ver ? 'Ocultar' : 'Ver'}
            </Boton>
          </div>
          <span className="text-xs text-tinta-tenue">De 8 a 64 letras, sin espacios.</span>
        </div>
      )}

      {usaNombreWeb && (
        <label className="grid gap-1 text-xs text-tinta-suave">
          Perfil en {NOMBRE_PLATAFORMA_ROBOT[plataforma as 'disney' | 'prime']}
          {perfilesWeb.length ? (
            <select
              className={clasesEntrada}
              value={nombreWeb}
              onChange={(ev) => elegirWeb(ev.target.value)}
            >
              <option value="">Elige el perfil</option>
              {perfilesWeb.map((p, i) => (
                <option key={`${i}-${p.nombre}`} value={p.nombre}>
                  {i + 1}. {p.nombre}
                  {p.conPin ? ' (con PIN)' : ''}
                </option>
              ))}
            </select>
          ) : (
            <input
              className={clasesEntrada}
              placeholder="Nombre como sale en la plataforma"
              maxLength={30}
              value={nombreWeb}
              onChange={(ev) => setNombreWeb(ev.target.value)}
            />
          )}
        </label>
      )}

      {(tipo === 'crear_perfil' || tipo === 'editar_perfil') && (
        <label className="grid gap-1 text-xs text-tinta-suave">
          {tipo === 'crear_perfil' ? 'Nombre del perfil' : 'Nombre nuevo'}
          <input
            className={clasesEntrada}
            maxLength={30}
            value={nombre}
            onChange={(ev) => setNombre(ev.target.value)}
          />
        </label>
      )}

      {tipo === 'llenar_perfiles' && (
        <label className="grid gap-1 text-xs text-tinta-suave">
          Nombres (opcional, separados por coma, en orden: perfil 1, 2, 3…)
          <input
            className={clasesEntrada}
            maxLength={330}
            placeholder="Vacío: 2, 3, 4… según los que ya haya"
            value={nombre}
            onChange={(ev) => setNombre(ev.target.value)}
          />
          <span className="text-tinta-tenue">
            Crea perfiles hasta tener los {c.perfilesPanel.length} del panel, cada uno con el PIN
            del perfil del panel con su número.
          </span>
        </label>
      )}

      {tipo === 'poner_pin' && (
        <label className="grid gap-1 text-xs text-tinta-suave">
          PIN (4 números)
          <input
            className={`${clasesEntrada} max-w-[8rem]`}
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            value={pin}
            onChange={(ev) => setPin(ev.target.value.replace(/\D/g, ''))}
          />
        </label>
      )}

      {usaPanel && c.perfilesPanel.length > 0 && (
        <label className="grid gap-1 text-xs text-tinta-suave">
          Perfil del panel (opcional, para actualizarlo aquí también)
          <select
            className={clasesEntrada}
            value={perfilId}
            onChange={(ev) => setPerfilId(ev.target.value)}
          >
            <option value="">Ninguno</option>
            {c.perfilesPanel.map((p) => (
              <option key={p.perfilId} value={p.perfilId}>
                {p.numero}. {p.nombre}
                {p.conPin ? ' (con PIN)' : ''}
              </option>
            ))}
          </select>
        </label>
      )}

      <ErrorGeneral error={error} />
      <div className="flex gap-2">
        <Boton
          type="submit"
          tamano="sm"
          cargando={cargando}
          disabled={!claveValida || cuerpo() === null}
        >
          Sí, hacerlo
        </Boton>
        <Boton type="button" tamano="sm" variante="fantasma" onClick={alCerrar}>
          Cancelar
        </Boton>
      </div>
    </form>
  );
}

function DetalleCuenta({
  c,
  plataforma,
  puedeGestionar,
}: {
  c: CuentaRobotPublica;
  plataforma: string;
  puedeGestionar: boolean;
}) {
  const [eligiendo, setEligiendo] = useState<TipoTareaRobot | null>(null);
  const { cargando, error, ejecutar } = useAccion();
  const ocupada = c.tareas.some(pendiente);
  return (
    <div className="grid gap-4 py-2 lg:grid-cols-2">
      <div className="grid content-start gap-3">
        {puedeGestionar && (
          <div className="grid gap-2">
            <p className="text-xs font-semibold text-tinta">Pedirle al robot</p>
            {!eligiendo && (
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {ACCIONES.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className="text-xs text-marca hover:underline"
                    onClick={() => setEligiendo(t)}
                  >
                    {NOMBRE_TAREA_ROBOT[t]}
                  </button>
                ))}
              </div>
            )}
            {ocupada && !eligiendo && (
              <p className="text-xs text-tinta-tenue">
                Ya tiene tareas pendientes: lo que pidas se hace después, en orden.
              </p>
            )}
            {eligiendo && (
              <FormAccion
                c={c}
                plataforma={plataforma}
                tipo={eligiendo}
                alCerrar={() => setEligiendo(null)}
              />
            )}
          </div>
        )}
        <div className="grid gap-1">
          <p className="text-xs font-semibold text-tinta">Perfiles: panel frente a la web</p>
          {c.comparacion ? (
            <Comparacion filas={c.comparacion} />
          ) : (
            <p className="text-xs text-tinta-tenue">
              Aún no se han leído los perfiles de la web. Pulsa «Revisar».
            </p>
          )}
        </div>
      </div>
      <div className="grid content-start gap-1">
        <p className="text-xs font-semibold text-tinta">Últimas tareas</p>
        <Historial
          tareas={c.tareas}
          cancelando={cargando}
          alCancelar={(id) => void ejecutar('POST', `/gestion-automatica/tareas/${id}/cancelar`)}
        />
        <ErrorGeneral error={error} />
      </div>
    </div>
  );
}

/** Lo que el robot aprendió de las personas; se puede olvidar lo que aprendió mal. */
function LoAprendido({
  plataforma,
  lista,
  puedeGestionar,
}: {
  plataforma: string;
  lista: AprendizajeRobotPublico[];
  puedeGestionar: boolean;
}) {
  const { cargando, error, ejecutar } = useAccion();
  return (
    <details className="text-xs text-tinta-suave">
      <summary className="cursor-pointer">Lo que el robot aprendió ({lista.length})</summary>
      <div className="mt-2 grid gap-2">
        <p className="text-tinta-tenue">
          Cuando el robot no encuentra un botón y tú lo pulsas en tu PC, lo recuerda y la próxima
          vez lo busca solo.
        </p>
        {lista.length === 0 ? (
          <p className="text-tinta-tenue">Todavía no ha aprendido nada.</p>
        ) : (
          <ul className="grid gap-1">
            {lista.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <span>
                  Para «{a.paso}» pulsa «<span className="text-tinta">{a.texto}</span>»
                </span>
                <span className="text-tinta-tenue">
                  ({a.veces} {a.veces === 1 ? 'vez' : 'veces'})
                </span>
                {puedeGestionar && (
                  <Boton
                    tamano="sm"
                    variante="fantasma"
                    cargando={cargando}
                    onClick={() =>
                      void ejecutar(
                        'DELETE',
                        `/gestion-automatica/${plataforma}/aprendizajes/${a.id}`,
                      )
                    }
                  >
                    Olvidar
                  </Boton>
                )}
              </li>
            ))}
          </ul>
        )}
        <ErrorGeneral error={error} />
      </div>
    </details>
  );
}

/** Cuentas de una plataforma: revisar y cambiar con el robot de tu PC (NV ACCESS o NV Robot). */
export function GestionPlataforma({
  datos,
  puedeGestionar,
  puedeAyudar,
}: {
  datos: ListaRobotPublica;
  puedeGestionar: boolean;
  /** Puede vincular una PC (la PC recibe las claves de las cuentas). */
  puedeAyudar: boolean;
}) {
  const router = useRouter();
  const { cargando, error, ejecutar } = useAccion();
  const [abierta, setAbierta] = useState<string | null>(null);
  const [elegidas, setElegidas] = useState<Set<string>>(new Set());
  const nombre = NOMBRE_PLATAFORMA_ROBOT[datos.plataforma];
  const { cuentas } = datos;

  const esperando = useMemo(
    () =>
      cuentas.flatMap((c) =>
        c.tareas
          .filter((t) => t.estado === 'esperando_ayuda' || t.estado === 'trabajando')
          .map((t) => ({ c, t })),
      ),
    [cuentas],
  );
  const pendientes = useMemo(
    () => cuentas.reduce((n, c) => n + c.tareas.filter(pendiente).length, 0),
    [cuentas],
  );
  const ocupado = pendientes > 0;
  const malas = cuentas.filter(
    (c) => c.ultimaRevision?.lectura && MALAS.includes(c.ultimaRevision.lectura.situacion),
  );

  useEffect(() => {
    if (!ocupado) return;
    const t = setInterval(() => router.refresh(), REFRESCO_MS);
    return () => clearInterval(t);
  }, [ocupado, router]);

  const alternar = (id: string) =>
    setElegidas((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function revisar(ids: string[] | null) {
    const r = await ejecutar(
      'POST',
      `/gestion-automatica/${datos.plataforma}/revisar`,
      ids ? { cuentaIds: ids } : {},
    );
    if (r) setElegidas(new Set());
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 px-5 pt-5 sm:px-6 sm:pt-6">
        <p className="text-sm text-tinta-suave">
          {cuentas.length} cuenta{cuentas.length === 1 ? '' : 's'} de {nombre}. Las tareas las hace
          el robot de tu PC (NV ACCESS) con tu Chrome y tu internet: entra con la contraseña
          guardada en la web y, si {nombre} pide un código, lo busca en tus correos o con el
          proveedor. Si aparece un captcha, lo resuelves en esa PC y sigue. «Revisar todas» las hace
          una a una, con una pausa al azar entre cuenta y cuenta para que la plataforma no la
          bloquee; al terminar verás aquí el resultado.
        </p>

        {malas.length > 0 && (
          <Alerta tono="peligro">
            {malas.length === 1 ? 'Una cuenta necesita' : `${malas.length} cuentas necesitan`}{' '}
            atención:{' '}
            {malas
              .map((c) => `${c.pista} (${SITUACION[c.ultimaRevision!.lectura!.situacion].texto})`)
              .join(', ')}
            . No se cambió su fecha de vencimiento.
          </Alerta>
        )}

        {esperando.map(({ c, t }) =>
          t.estado === 'esperando_ayuda' ? (
            <Alerta key={t.id} tono="aviso">
              {NOMBRE_TAREA_ROBOT[t.tipo]} en {c.pista}: {t.mensaje ?? 'el robot espera ayuda'}.
              Resuélvelo en esa PC.
            </Alerta>
          ) : t.enPc ? (
            <Alerta key={t.id} tono="info">
              {NOMBRE_TAREA_ROBOT[t.tipo]} en {c.pista}: trabajando en la PC «{t.enPc}».
            </Alerta>
          ) : null,
        )}

        {puedeGestionar && (
          <RobotEnPc pcs={datos.pcs} puedeVincular={puedeAyudar} plataforma={datos.plataforma} />
        )}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <span />
          {puedeGestionar && (
            <div className="flex flex-wrap gap-2">
              {elegidas.size > 0 && (
                <Boton
                  tamano="sm"
                  variante="secundario"
                  cargando={cargando}
                  onClick={() => void revisar([...elegidas])}
                >
                  Revisar {elegidas.size} elegida{elegidas.size === 1 ? '' : 's'}
                </Boton>
              )}
              <Boton
                tamano="sm"
                cargando={cargando}
                disabled={!cuentas.length}
                onClick={() => void revisar(null)}
              >
                <RefreshCw className="size-4" aria-hidden="true" />
                Revisar todas (una por una)
              </Boton>
            </div>
          )}
        </div>
        <ErrorGeneral error={error} />
        <LoAprendido
          plataforma={datos.plataforma}
          lista={datos.aprendizajes}
          puedeGestionar={puedeGestionar}
        />
        {!ocupado && <ResumenRevision cuentas={cuentas} />}
        {ocupado && (
          <p className="text-xs text-tinta-tenue">
            {pendientes} tarea{pendientes === 1 ? '' : 's'} pendiente{pendientes === 1 ? '' : 's'}.
            La lista se actualiza sola.
          </p>
        )}
      </div>

      {cuentas.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-tinta-tenue sm:px-6">
          No hay cuentas de {nombre} en Plataformas.
        </p>
      ) : (
        <Tabla minimo="52rem">
          <Encabezados
            columnas={[
              ...(puedeGestionar ? [''] : []),
              'Cuenta',
              'Estado',
              'Vencimiento',
              'Perfiles',
              'Última tarea',
              '',
            ]}
          />
          <Cuerpo>
            {cuentas.map((c) => {
              const ultima = c.tareas[0];
              const abiertaEsta = abierta === c.cuentaId;
              return (
                <FilaCuenta
                  key={c.cuentaId}
                  columnas={puedeGestionar ? 7 : 6}
                  abierta={abiertaEsta}
                  detalle={
                    <DetalleCuenta
                      c={c}
                      plataforma={datos.plataforma}
                      puedeGestionar={puedeGestionar}
                    />
                  }
                >
                  {puedeGestionar && (
                    <Celda primera>
                      <input
                        type="checkbox"
                        aria-label={`Elegir ${c.pista}`}
                        checked={elegidas.has(c.cuentaId)}
                        onChange={() => alternar(c.cuentaId)}
                      />
                    </Celda>
                  )}
                  <Celda primera={!puedeGestionar}>
                    <span className="grid gap-0.5">
                      <span className="font-medium text-tinta">{c.pista}</span>
                      <span className="text-xs text-tinta-tenue">
                        {c.servicio}
                        {c.conSesion ? ' · sesión guardada' : ''}
                      </span>
                    </span>
                  </Celda>
                  <Celda>
                    <Revision c={c} />
                  </Celda>
                  <Celda>
                    <Vencimiento c={c} nombre={nombre} />
                  </Celda>
                  <Celda>
                    <Perfiles c={c} />
                  </Celda>
                  <Celda>
                    {ultima ? (
                      <span className="grid gap-0.5 text-xs">
                        <span className="text-tinta-suave">{NOMBRE_TAREA_ROBOT[ultima.tipo]}</span>
                        <EstadoTarea t={ultima} />
                      </span>
                    ) : (
                      <span className="text-tinta-tenue">—</span>
                    )}
                  </Celda>
                  <Celda>
                    <Boton
                      tamano="sm"
                      variante="fantasma"
                      aria-expanded={abiertaEsta}
                      onClick={() => setAbierta(abiertaEsta ? null : c.cuentaId)}
                    >
                      {abiertaEsta ? 'Cerrar' : 'Abrir'}
                    </Boton>
                  </Celda>
                </FilaCuenta>
              );
            })}
          </Cuerpo>
        </Tabla>
      )}
    </div>
  );
}

function FilaCuenta({
  children,
  detalle,
  abierta,
  columnas,
}: {
  children: ReactNode;
  detalle: ReactNode;
  abierta: boolean;
  columnas: number;
}) {
  return (
    <>
      <tr className="align-top">{children}</tr>
      {abierta && (
        <tr className="bg-white/[0.02]">
          <td colSpan={columnas} className="px-5 sm:px-6">
            {detalle}
          </td>
        </tr>
      )}
    </>
  );
}
