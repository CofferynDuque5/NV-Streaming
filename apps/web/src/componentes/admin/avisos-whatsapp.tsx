'use client';

import { ajustesWhatsAppSchema, type PanelAvisosWhatsApp } from '@nv/shared';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { Campo } from '@/componentes/ui/campo';
import { Insignia } from '@/componentes/ui/insignia';
import { Interruptor } from '@/componentes/ui/interruptor';
import { Casilla, Selector } from '@/componentes/ui/selector';
import { CabeceraTarjeta, Tarjeta } from '@/componentes/ui/tarjeta';
import { textoHora } from '@/lib/automatizaciones';
import { ErrorGeneral, useAccion } from './piezas';

type ClaveNumero = 'pausaMinSegundos' | 'pausaMaxSegundos' | 'maxPorHora' | 'maxPorDia';

const NUMEROS: { clave: ClaveNumero; etiqueta: string; min: number; max: number }[] = [
  { clave: 'pausaMinSegundos', etiqueta: 'Pausa mínima (s)', min: 5, max: 600 },
  { clave: 'pausaMaxSegundos', etiqueta: 'Pausa máxima (s)', min: 5, max: 600 },
  { clave: 'maxPorHora', etiqueta: 'Máximo por hora', min: 1, max: 60 },
  { clave: 'maxPorDia', etiqueta: 'Máximo por día', min: 1, max: 500 },
];

/** Cada media hora del día; el valor guardado se añade si no cae en punto ni y media. */
const mediasHoras = (guardado: number) =>
  [...new Set([...Array.from({ length: 49 }, (_, i) => i * 30), guardado])].sort((a, b) => a - b);

const textoMinuto = (m: number) =>
  m === 1440
    ? 'Medianoche'
    : textoHora(Math.floor(m / 60)).replace(':00', `:${String(m % 60).padStart(2, '0')}`);

export function AvisosWhatsApp({
  panel,
  editable,
}: {
  panel: PanelAvisosWhatsApp;
  editable: boolean;
}) {
  const { ajustes: a, numero, cola, clientes } = panel;
  const [activo, setActivo] = useState(a.activo);
  const [desde, setDesde] = useState(String(a.desdeMinuto));
  const [hasta, setHasta] = useState(String(a.hastaMinuto));
  const [numeros, setNumeros] = useState<Record<ClaveNumero, string>>({
    pausaMinSegundos: String(a.pausaMinSegundos),
    pausaMaxSegundos: String(a.pausaMaxSegundos),
    maxPorHora: String(a.maxPorHora),
    maxPorDia: String(a.maxPorDia),
  });
  const [avisos, setAvisos] = useState(() =>
    panel.avisos.filter((x) => x.whatsapp).map((x) => x.tipo),
  );
  const [guardado, setGuardado] = useState(false);
  const { cargando, error, campos, ejecutar, limpiar } = useAccion();

  const cuerpo = { activo, desdeMinuto: desde, hastaMinuto: hasta, ...numeros, avisos };
  const revision = ajustesWhatsAppSchema.safeParse(cuerpo);
  const errorDe = (clave: string) =>
    (revision.success ? undefined : revision.error.issues.find((i) => i.path[0] === clave))
      ?.message ?? campos[clave];
  const tocar = () => {
    setGuardado(false);
    limpiar();
  };

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!revision.success) return;
    if (await ejecutar('PUT', '/avisos-whatsapp', revision.data)) setGuardado(true);
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Tarjeta className="min-w-0">
        <form onSubmit={enviar} noValidate aria-label="Avisos por WhatsApp">
          <div className="flex items-start justify-between gap-4 border-b border-borde p-5 sm:p-6">
            <div className="grid gap-1">
              <h2 id="titulo-envio" className="font-semibold">
                Enviar avisos por WhatsApp
              </h2>
              <p className="text-sm text-tinta-suave">
                Apagado no sale nada por este número: los avisos siguen por correo.
              </p>
            </div>
            <Interruptor
              activo={activo}
              disabled={!editable}
              onCambiar={(v) => {
                setActivo(v);
                tocar();
              }}
              aria-labelledby="titulo-envio"
            />
          </div>
          <div className="grid gap-6 p-5 sm:p-6">
            {!numero.conectado && (
              <Alerta tono="aviso" titulo="Tu número no está conectado">
                Vincúlalo con el código QR en{' '}
                <Link
                  href="/admin/soporte/whatsapp"
                  className="font-medium text-marca hover:underline"
                >
                  Soporte › WhatsApp
                </Link>
                . Mientras tanto los avisos esperan turno y, si pasa un día, se descartan.
              </Alerta>
            )}
            <fieldset className="grid gap-4 sm:grid-cols-2" disabled={!editable}>
              <legend className="mb-3 text-sm font-semibold">Horario y ritmo</legend>
              {(
                [
                  ['desdeMinuto', 'Desde', desde, setDesde, a.desdeMinuto],
                  ['hastaMinuto', 'Hasta', hasta, setHasta, a.hastaMinuto],
                ] as const
              ).map(([clave, etiqueta, valor, poner, guardadoAntes]) => (
                <Selector
                  key={clave}
                  etiqueta={etiqueta}
                  name={clave}
                  value={valor}
                  error={errorDe(clave)}
                  onChange={(e) => {
                    poner(e.currentTarget.value);
                    tocar();
                  }}
                >
                  {mediasHoras(guardadoAntes)
                    .filter((m) => clave === 'hastaMinuto' || m < 1440)
                    .map((m) => (
                      <option key={m} value={String(m)}>
                        {textoMinuto(m)}
                      </option>
                    ))}
                </Selector>
              ))}
              {NUMEROS.map(({ clave, etiqueta, min, max }) => (
                <Campo
                  key={clave}
                  etiqueta={etiqueta}
                  name={clave}
                  type="number"
                  inputMode="numeric"
                  min={min}
                  max={max}
                  value={numeros[clave]}
                  error={errorDe(clave)}
                  onChange={(e) => {
                    const v = e.currentTarget.value;
                    setNumeros((prev) => ({ ...prev, [clave]: v }));
                    tocar();
                  }}
                />
              ))}
              <p className="text-xs text-tinta-tenue sm:col-span-2">
                WhatsApp puede bloquear un número que escribe muchos mensajes seguidos. Empieza con
                pocos y sube despacio.
              </p>
            </fieldset>
            <fieldset className="grid gap-3" disabled={!editable}>
              <legend className="mb-3 text-sm font-semibold">Qué avisos salen por WhatsApp</legend>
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
                  <Boton type="submit" cargando={cargando} disabled={!revision.success}>
                    Guardar cambios
                  </Boton>
                </div>
              </>
            )}
          </div>
        </form>
      </Tarjeta>
      <aside className="grid min-w-0 gap-6" aria-label="Estado de los envíos">
        <Tarjeta>
          <CabeceraTarjeta titulo="Hoy" />
          <dl className="grid grid-cols-2 gap-4 p-5 text-sm">
            {(
              [
                ['En espera', cola.pendientes],
                ['Enviados hoy', `${cola.enviadosHoy} de ${a.maxPorDia}`],
                ['En la última hora', `${cola.enviadosHora} de ${a.maxPorHora}`],
                ['No salieron', cola.fallidosHoy],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="grid gap-0.5">
                <dt className="text-xs text-tinta-tenue">{k}</dt>
                <dd className="font-titulo text-base font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          {editable && cola.pendientes > 0 && <VaciarCola pendientes={cola.pendientes} />}
        </Tarjeta>
        {clientes.sinPermiso > 0 && (
          <Alerta tono="aviso" titulo="Clientes sin permiso">
            {clientes.sinPermiso} de {clientes.conWhatsApp} clientes con WhatsApp no tienen anotado
            que aceptaron recibir mensajes, y no se les escribe. Se anota al editar su ficha, solo
            si lo autorizaron.
          </Alerta>
        )}
      </aside>
    </div>
  );
}

/** Freno de mano: pide confirmar porque lo descartado no se recupera. */
function VaciarCola({ pendientes }: { pendientes: number }) {
  const [confirmando, setConfirmando] = useState(false);
  const { cargando, error, ejecutar } = useAccion();
  return (
    <div className="grid gap-3 border-t border-borde p-5">
      {confirmando ? (
        <>
          <p className="text-sm">
            Se descartan {pendientes} {pendientes === 1 ? 'aviso' : 'avisos'} que esperan turno. No
            se puede deshacer.
          </p>
          <div className="flex flex-wrap gap-2">
            <Boton
              variante="peligro"
              tamano="sm"
              cargando={cargando}
              onClick={() =>
                void ejecutar('POST', '/avisos-whatsapp/vaciar').then((r) => {
                  if (r) setConfirmando(false);
                })
              }
            >
              Sí, descartar
            </Boton>
            <Boton variante="fantasma" tamano="sm" onClick={() => setConfirmando(false)}>
              No
            </Boton>
          </div>
        </>
      ) : (
        <Boton variante="secundario" tamano="sm" onClick={() => setConfirmando(true)}>
          Descartar los que esperan
        </Boton>
      )}
      <ErrorGeneral error={error} />
    </div>
  );
}
