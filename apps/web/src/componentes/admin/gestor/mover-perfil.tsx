'use client';

import { esTitular } from '@nv/shared';
import { ArrowRightLeft } from 'lucide-react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { formatearDia } from '@/lib/formato';
import { Dialogo, CopiarIcono } from './piezas';
import { type PropsMover, useMoverPerfil } from './use-mover-perfil';

/**
 * «Mover» como en el Gestor: se ve dónde está ahora y, por opción, las cuentas
 * con lugares libres con su correo completo y sus perfiles o cupos libres.
 * - Alquiler: pasa solo el cliente (vencimiento, responsable y precio); su
 *   correo de miembro no viaja y el lugar donde estaba queda vacío.
 * - Cupo de una cuenta principal: con el correo del cliente unido al plan.
 * - Correo del cliente: se crea una cuenta individual con su correo.
 * Al terminar se abre el mensaje con los datos nuevos para enviárselo.
 */
export function MoverPerfil(props: PropsMover) {
  const { cuentaId, perfil, tipo, correoActual } = props;
  const {
    abierto,
    setAbierto,
    destinos,
    errorLista,
    elegido,
    setElegido,
    filtro,
    setFiltro,
    opciones,
    opcion,
    setOpcion,
    correoCliente,
    setCorreoCliente,
    claveCliente,
    setClaveCliente,
    correoMiembro,
    setCorreoMiembro,
    claveMiembro,
    setClaveMiembro,
    errorCrear,
    error,
    textos,
    ocupado,
    abrir,
    mover,
    visibles,
    contar,
    dias,
    faltaMiembro,
    listo,
    ahora,
  } = useMoverPerfil(props);

  return (
    <>
      <Boton
        tamano="sm"
        variante="fantasma"
        icono={<ArrowRightLeft className="size-3.5" />}
        onClick={() => void abrir()}
        aria-label={`Mover ${perfil.nombre}`}
      >
        Mover
      </Boton>
      {abierto && (
        <Dialogo
          titulo={`Mover a ${perfil.asignacion?.cliente.nombre ?? 'el cliente'}`}
          icono={<ArrowRightLeft className="size-5 text-marca" aria-hidden="true" />}
          onCerrar={() => {
            setAbierto(false);
            setElegido(null);
          }}
          bloquear={ocupado}
          ancho="max-w-2xl"
        >
          <div className="grid gap-1 rounded-xl border border-borde bg-hundida p-3 text-sm">
            <span className="text-xs text-tinta-tenue">Ahora está en</span>
            <span className="flex min-w-0 items-center gap-1 font-mono">
              <span className="truncate">{ahora}</span>
              {correoActual && !correoActual.includes('•') && (
                <CopiarIcono valor={correoActual} que="el correo actual" />
              )}
            </span>
          </div>
          <div role="radiogroup" aria-label="Adónde lo mueves" className="flex flex-wrap gap-2">
            {opciones.map((o) => {
              const n = o.opcion === 'correo_cliente' ? null : contar(o.opcion);
              return (
                <button
                  key={o.opcion}
                  type="button"
                  role="radio"
                  aria-checked={opcion === o.opcion}
                  onClick={() => {
                    setOpcion(o.opcion);
                    setElegido(null);
                  }}
                  className={`rounded-xl border px-3 py-1.5 text-sm ${
                    opcion === o.opcion
                      ? 'border-marca bg-marca/15 font-semibold'
                      : 'border-borde hover:border-cian'
                  }`}
                >
                  {o.nombre}
                  {n !== null && destinos ? (
                    <span className="ml-1.5 rounded-full bg-hundida px-1.5 text-xs tabular-nums">
                      {n}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <p className="text-sm text-tinta-suave">
            {opcion === 'alquiler'
              ? 'Pasa solo el cliente con su fecha de vencimiento, su responsable y su precio. Su correo y clave de miembro no se copian, y el lugar donde estaba queda vacío.'
              : opcion === 'cupo'
                ? 'Cupos libres de las cuentas principales. Entra con su propio correo unido al plan.'
                : opcion === 'correo_cliente'
                  ? 'Se crea una cuenta individual con el correo del cliente y pasa ahí con su vencimiento, responsable y precio. El lugar donde estaba queda vacío.'
                  : `Pasa con su suscripción y sus fechas. Donde estaba queda libre y cada ${textos.lugar.toLowerCase()} conserva su PIN. Primero las cuentas que vencen más tarde.`}
          </p>
          {opcion === 'correo_cliente' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-sm">
                Correo del cliente
                <input
                  type="email"
                  value={correoCliente}
                  onChange={(e) => setCorreoCliente(e.currentTarget.value)}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="correo.del.cliente@gmail.com"
                  className="h-10 rounded-xl border border-borde bg-hundida px-3"
                />
              </label>
              <label className="grid gap-1 text-sm">
                Contraseña (opcional)
                <input
                  type="password"
                  value={claveCliente}
                  onChange={(e) => setClaveCliente(e.currentTarget.value)}
                  autoComplete="new-password"
                  className="h-10 rounded-xl border border-borde bg-hundida px-3"
                />
              </label>
              {errorCrear && (
                <Alerta tono="peligro" className="sm:col-span-2">
                  {errorCrear.mensaje}
                </Alerta>
              )}
            </div>
          ) : (
            <>
              <input
                type="search"
                value={filtro}
                onChange={(e) => setFiltro(e.currentTarget.value)}
                placeholder="Buscar por correo"
                aria-label="Buscar por correo"
                className="h-10 rounded-xl border border-borde bg-hundida px-3 text-sm"
              />
              {errorLista && <Alerta tono="peligro">{errorLista}</Alerta>}
              {!destinos && !errorLista && <p className="text-sm text-tinta-tenue">Buscando…</p>}
              {destinos && visibles.length === 0 && (
                <Alerta tono="info">
                  No hay {textos.lugares.toLowerCase()} libres para esta opción. Agrega una cuenta o
                  libera uno.
                </Alerta>
              )}
              <ul className="grid gap-2">
                {visibles.map(({ d, libres }) => {
                  const n = dias(d.facturaEn);
                  return (
                    <li key={d.cuentaId} className="grid gap-2 rounded-xl border border-borde p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span className="flex min-w-0 items-center gap-1 font-mono font-medium">
                          <span className="truncate" title={d.correo ?? d.pista}>
                            {d.correo ?? d.pista}
                          </span>
                          {d.correo && <CopiarIcono valor={d.correo} que="el correo" />}
                        </span>
                        <span className="text-xs text-tinta-tenue">
                          {d.individual
                            ? tipo === 'perfiles'
                              ? 'Individual'
                              : 'De alquiler'
                            : `${libres.length} libre${libres.length === 1 ? '' : 's'} de ${d.total ?? '?'}`}
                          {d.plan ? ` · ${d.plan}` : ''}
                          {d.facturaEn
                            ? ` · vence ${formatearDia(d.facturaEn)}${n !== null ? ` (en ${n} días)` : ''}`
                            : ''}
                          {d.cuentaId === cuentaId ? ' · esta cuenta' : ''}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {libres.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setElegido(p.id)}
                            aria-pressed={elegido === p.id}
                            className={`rounded-lg border px-2.5 py-1 text-xs ${
                              elegido === p.id
                                ? 'border-cian bg-cian/15 font-semibold'
                                : 'border-borde hover:border-cian'
                            }`}
                          >
                            {d.individual
                              ? 'Cuenta entera'
                              : tipo === 'perfiles'
                                ? `${textos.lugar} ${p.numero}`
                                : esTitular(tipo, p.numero)
                                  ? `${textos.lugar} ${p.numero} (titular)`
                                  : `${textos.lugar} ${p.numero}`}
                            {p.respaldo ? ' · respaldo' : ''}
                          </button>
                        ))}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {opcion === 'cupo' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1 text-sm">
                    {perfil.tieneMiembro
                      ? 'Otro correo para el plan (opcional)'
                      : 'Correo del cliente para el plan'}
                    <input
                      type="email"
                      value={correoMiembro}
                      onChange={(e) => setCorreoMiembro(e.currentTarget.value)}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="correo.del.miembro@gmail.com"
                      className="h-10 rounded-xl border border-borde bg-hundida px-3"
                    />
                    {perfil.tieneMiembro && (
                      <span className="text-xs text-tinta-tenue">
                        Vacío: pasa con el correo que ya tiene.
                      </span>
                    )}
                  </label>
                  <label className="grid gap-1 text-sm">
                    Clave del miembro (opcional)
                    <input
                      type="password"
                      value={claveMiembro}
                      onChange={(e) => setClaveMiembro(e.currentTarget.value)}
                      autoComplete="new-password"
                      className="h-10 rounded-xl border border-borde bg-hundida px-3"
                    />
                  </label>
                </div>
              )}
            </>
          )}
          {faltaMiembro && (
            <Alerta tono="aviso">Escribe el correo del cliente para unirlo al plan.</Alerta>
          )}
          {error && <Alerta tono="peligro">{error.mensaje}</Alerta>}
          <div className="flex flex-wrap justify-end gap-2">
            <Boton variante="fantasma" onClick={() => setAbierto(false)} disabled={ocupado}>
              Cancelar
            </Boton>
            <Boton cargando={ocupado} disabled={!listo} onClick={() => void mover()}>
              {listo
                ? 'Mover y armar mensaje'
                : opcion === 'correo_cliente'
                  ? 'Escribe el correo'
                  : 'Elige destino'}
            </Boton>
          </div>
        </Dialogo>
      )}
    </>
  );
}
