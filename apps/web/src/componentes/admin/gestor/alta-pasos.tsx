'use client';

import { esTitular, formatearMonto, MESES_ALTA, type Moneda } from '@nv/shared';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { formatearDia } from '@/lib/formato';
import { Opcion } from './piezas';
import { type Canal, sumarMeses, precioMes, type Alta } from './use-alta-perfil';

const campoClase = 'h-10 w-full rounded-xl border border-borde bg-hundida px-3 text-sm';

/** Paso 1: el lugar y, si se une a un plan familiar, el correo del miembro. */
export function PasoLugar({ alta }: { alta: Alta }) {
  const {
    textos,
    conMiembro,
    lugar,
    setLugar,
    usuarioMiembro,
    setUsuarioMiembro,
    claveMiembro,
    setClaveMiembro,
    campos,
    perfil,
    tipo,
  } = alta;
  return (
    <div className="grid gap-3">
      <p className="text-sm text-tinta-suave">{textos.descripcion}</p>
      {conMiembro ? (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">¿Cómo entra el cliente?</legend>
          <Opcion nombre="lugar" valor="alquiler" actual={lugar} onElegir={setLugar}>
            Correo de alquiler: entra con los datos de la cuenta
          </Opcion>
          <Opcion nombre="lugar" valor="plan" actual={lugar} onElegir={setLugar}>
            Unido a un plan: entra con su propio correo
          </Opcion>
          {lugar === 'plan' && (
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid gap-1 text-sm">
                Correo del miembro
                <input
                  value={usuarioMiembro}
                  onChange={(e) => setUsuarioMiembro(e.currentTarget.value)}
                  placeholder="correo.del.cliente@gmail.com"
                  autoComplete="off"
                  spellCheck={false}
                  className={campoClase}
                />
              </label>
              <label className="grid gap-1 text-sm">
                Clave del miembro (opcional)
                <input
                  type="password"
                  value={claveMiembro}
                  onChange={(e) => setClaveMiembro(e.currentTarget.value)}
                  autoComplete="new-password"
                  className={campoClase}
                />
              </label>
              {(campos.usuarioMiembro || campos.claveMiembro) && (
                <p className="text-xs text-peligro sm:col-span-2">
                  {campos.usuarioMiembro ?? campos.claveMiembro}
                </p>
              )}
            </div>
          )}
        </fieldset>
      ) : (
        <p className="rounded-xl border border-borde px-3 py-2 text-sm">
          {perfil.nombre}
          {esTitular(tipo, perfil.numero) ? ' · titular (correo de alquiler)' : ''}
          {textos.usaPin
            ? perfil.tienePin
              ? ' · con PIN guardado'
              : ' · sin PIN (puedes ponerlo en Editar)'
            : ''}
        </p>
      )}
    </div>
  );
}

/** Paso 2: un cliente que ya está o uno nuevo con su canal. */
export function PasoCliente({ alta }: { alta: Alta }) {
  const {
    modoCliente,
    setModoCliente,
    busqueda,
    setBusqueda,
    clientes,
    clienteElegido,
    setClienteElegido,
    nombre,
    setNombre,
    canal,
    setCanal,
    contacto,
    setContacto,
    aceptaWhatsapp,
    setAceptaWhatsapp,
    campos,
    buscarClientes,
    datos,
  } = alta;
  return (
    <div className="grid gap-3">
      {datos.puedeCrearCliente && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Opcion nombre="cliente" valor="existente" actual={modoCliente} onElegir={setModoCliente}>
            Ya es cliente
          </Opcion>
          <Opcion nombre="cliente" valor="nuevo" actual={modoCliente} onElegir={setModoCliente}>
            Cliente nuevo
          </Opcion>
        </div>
      )}
      {modoCliente === 'existente' ? (
        <div className="grid gap-2">
          <form
            role="search"
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void buscarClientes(busqueda);
            }}
          >
            <input
              aria-label="Buscar cliente"
              value={busqueda}
              onChange={(e) => setBusqueda(e.currentTarget.value)}
              placeholder="Nombre, correo o teléfono"
              className={`${campoClase} min-w-0 flex-1`}
            />
            <Boton tamano="sm" variante="secundario" type="submit">
              Buscar
            </Boton>
          </form>
          {clientes === null ? (
            <p className="text-xs text-tinta-tenue">Cargando…</p>
          ) : clientes.length === 0 ? (
            <p className="text-xs text-tinta-tenue">No hay clientes con ese nombre.</p>
          ) : (
            <ul className="grid max-h-56 gap-1 overflow-y-auto">
              {clientes.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    aria-pressed={clienteElegido?.id === c.id}
                    onClick={() => setClienteElegido(c)}
                    className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${
                      clienteElegido?.id === c.id
                        ? 'border-cian bg-cian/10'
                        : 'border-borde hover:border-cian'
                    }`}
                  >
                    <span className="block font-medium">{c.nombre}</span>
                    <span className="block text-xs text-tinta-tenue">
                      {c.correo ?? 'Sin correo'} · {c.suscripcionesActivas} activas
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="grid gap-2">
          <label className="grid gap-1 text-sm">
            Nombre
            <input
              value={nombre}
              onChange={(e) => setNombre(e.currentTarget.value)}
              maxLength={120}
              className={campoClase}
            />
          </label>
          {campos['clienteNuevo.nombre'] && (
            <p className="text-xs text-peligro">{campos['clienteNuevo.nombre']}</p>
          )}
          <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
            <label className="grid gap-1 text-sm">
              Canal
              <select
                value={canal}
                onChange={(e) => setCanal(e.currentTarget.value as Canal)}
                className={campoClase}
              >
                <option value="whatsapp">WhatsApp</option>
                <option value="telegram">Telegram</option>
                <option value="correo">Correo</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              {canal === 'whatsapp'
                ? 'Número (con código de país)'
                : canal === 'telegram'
                  ? 'Usuario de Telegram'
                  : 'Correo'}
              <input
                value={contacto}
                onChange={(e) => setContacto(e.currentTarget.value)}
                inputMode={canal === 'whatsapp' ? 'tel' : canal === 'correo' ? 'email' : 'text'}
                placeholder={
                  canal === 'whatsapp'
                    ? '+58 414 1234567'
                    : canal === 'telegram'
                      ? '@usuario'
                      : 'cliente@gmail.com'
                }
                className={campoClase}
              />
            </label>
          </div>
          {(campos['clienteNuevo.whatsapp'] ||
            campos['clienteNuevo.telegram'] ||
            campos['clienteNuevo.correo']) && (
            <p className="text-xs text-peligro">
              {campos['clienteNuevo.whatsapp'] ??
                campos['clienteNuevo.telegram'] ??
                campos['clienteNuevo.correo']}
            </p>
          )}
          {canal === 'whatsapp' && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={aceptaWhatsapp}
                onChange={(e) => setAceptaWhatsapp(e.currentTarget.checked)}
              />
              Acepta recibir avisos por WhatsApp
            </label>
          )}
        </div>
      )}
    </div>
  );
}

/** Paso 3: plan, plazo, precio y, si pagó, con qué método. */
export function PasoPlazo({ alta }: { alta: Alta }) {
  const {
    hoy,
    planes,
    planId,
    plazo,
    setPlazo,
    fecha,
    setFecha,
    moneda,
    setMoneda,
    precio,
    setPrecio,
    metodoId,
    setMetodoId,
    referencia,
    setReferencia,
    campos,
    plan,
    exacta,
    meses,
    vence,
    total,
    metodosMoneda,
    monedas,
    cuentaAntes,
    elegirPlan,
    datos,
  } = alta;
  return (
    <div className="grid gap-3">
      {planes && planes.length === 0 ? (
        <Alerta tono="aviso">
          Este servicio no tiene planes de suscripción activos: crea uno en el catálogo.
        </Alerta>
      ) : (
        <label className="grid gap-1 text-sm">
          Plan
          <select
            value={planId}
            onChange={(e) =>
              elegirPlan(
                planes?.find((p) => p.id === e.currentTarget.value),
                moneda,
              )
            }
            className={campoClase}
          >
            {(planes ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.nombre}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Plazo</legend>
        <div className="flex flex-wrap gap-1.5">
          {MESES_ALTA.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={plazo === String(m)}
              onClick={() => setPlazo(String(m))}
              className={`rounded-xl border px-3 py-1.5 text-sm ${
                plazo === String(m) ? 'border-cian bg-cian/10 font-semibold' : 'border-borde'
              }`}
            >
              {m} {m === 1 ? 'mes' : 'meses'}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={exacta}
            onClick={() => {
              setPlazo('fecha');
              if (!fecha && hoy) setFecha(sumarMeses(hoy, 1));
            }}
            className={`rounded-xl border px-3 py-1.5 text-sm ${
              exacta ? 'border-cian bg-cian/10 font-semibold' : 'border-borde'
            }`}
          >
            Fecha exacta
          </button>
        </div>
        {exacta && (
          <input
            type="date"
            aria-label="Vence el"
            value={fecha}
            min={hoy}
            onChange={(e) => setFecha(e.currentTarget.value)}
            className={`${campoClase} w-48`}
          />
        )}
        {(campos.vence || campos.meses) && (
          <p className="text-xs text-peligro">{campos.vence ?? campos.meses}</p>
        )}
        {vence && <p className="text-xs text-tinta-suave">Vence el {formatearDia(vence)}.</p>}
        {cuentaAntes && datos.facturaEn && (
          <Alerta tono="aviso">
            La cuenta se cobra el {formatearDia(datos.facturaEn)}, antes de que venza este cliente:
            recuerda renovarla.
          </Alerta>
        )}
      </fieldset>
      <div className="grid gap-2 sm:grid-cols-[8rem_1fr]">
        <label className="grid gap-1 text-sm">
          Moneda
          <select
            value={moneda}
            onChange={(e) => {
              const m = e.currentTarget.value as Moneda;
              setMoneda(m);
              setMetodoId('');
              if (plan) setPrecio(precioMes(plan, m));
            }}
            className={campoClase}
          >
            {monedas.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          {exacta ? 'Precio total' : 'Precio por mes'}
          <input
            value={precio}
            inputMode="decimal"
            onChange={(e) => setPrecio(e.currentTarget.value)}
            className={campoClase}
          />
        </label>
      </div>
      {campos.precio && <p className="text-xs text-peligro">{campos.precio}</p>}
      {datos.puedeCobrar && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">
            Pagó con
            <select
              value={metodoId}
              onChange={(e) => setMetodoId(e.currentTarget.value)}
              className={campoClase}
            >
              <option value="">Todavía no (no entra en Caja)</option>
              {metodosMoneda.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nombre}
                </option>
              ))}
            </select>
          </label>
          {metodoId && (
            <label className="grid gap-1 text-sm">
              Referencia (opcional)
              <input
                value={referencia}
                onChange={(e) => setReferencia(e.currentTarget.value)}
                maxLength={80}
                className={campoClase}
              />
            </label>
          )}
          {(campos.metodoCobroId || campos.referenciaExterna) && (
            <p className="text-xs text-peligro sm:col-span-2">
              {campos.metodoCobroId ?? campos.referenciaExterna}
            </p>
          )}
        </div>
      )}
      <p className="rounded-xl bg-hundida px-3 py-2 text-sm">
        Total:{' '}
        <strong>{Number.isFinite(total) ? formatearMonto(total.toFixed(2), moneda) : '—'}</strong>
        {!exacta && meses > 1 ? ` (${meses} meses)` : ''}
        {metodoId ? ' · entra en Caja hoy' : ''}
      </p>
    </div>
  );
}
