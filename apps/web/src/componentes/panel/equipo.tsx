'use client';

import {
  type ClienteResumen,
  ETIQUETAS_ROL,
  ROLES,
  type Rol,
  type UsuarioPublico,
} from '@nv/shared';
import { Search, UserPlus, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { Campo, clasesEntrada } from '@/componentes/ui/campo';
import { type ErrorLlamada, erroresPorCampo, llamarApi } from '@/lib/api-cliente';

export function SelectorRol({
  name,
  defaultValue,
  id,
  onChange,
}: {
  name: string;
  defaultValue?: Rol;
  id?: string;
  onChange?: (rol: Rol) => void;
}) {
  return (
    <select
      id={id}
      name={name}
      defaultValue={defaultValue ?? 'operador'}
      onChange={(e) => onChange?.(e.currentTarget.value as Rol)}
      className={clasesEntrada}
    >
      {ROLES.map((r) => (
        <option key={r} value={r}>
          {ETIQUETAS_ROL[r]}
        </option>
      ))}
    </select>
  );
}

export function InvitarPersona() {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [error, setError] = useState<ErrorLlamada | null>(null);
  const [cargando, setCargando] = useState(false);
  const [invitada, setInvitada] = useState<string | null>(null);
  const [rol, setRol] = useState<Rol>('operador');
  // Rol cliente: su ficha que ya existe, para que al entrar vea sus cuentas.
  const [busqueda, setBusqueda] = useState('');
  const [buscando, setBuscando] = useState(false);
  const [encontrados, setEncontrados] = useState<ClienteResumen[] | null>(null);
  const [ficha, setFicha] = useState<ClienteResumen | null>(null);

  async function buscar() {
    const q = busqueda.trim();
    if (q.length < 2) return;
    setBuscando(true);
    const r = await llamarApi<{ elementos: ClienteResumen[] }>(
      'GET',
      `/clientes?${new URLSearchParams({ busqueda: q, porPagina: '10' })}`,
    );
    setBuscando(false);
    setEncontrados(r.ok ? r.datos.elementos : []);
  }

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formulario = e.currentTarget;
    const d = new FormData(formulario);
    setCargando(true);
    setError(null);
    const correo = String(d.get('correo') ?? '').trim();
    if (rol === 'cliente' && ficha) {
      // Se invita desde su ficha: la cuenta queda ligada a ella y ve sus cuentas al entrar.
      const r = await llamarApi<{ correo: string | null }>(
        'POST',
        `/clientes/${ficha.id}/invitar`,
        {
          ...(correo ? { correo } : {}),
        },
      );
      setCargando(false);
      if (!r.ok) return setError(r.error);
      setInvitada(r.datos.correo ?? correo);
      formulario.reset();
      setFicha(null);
      setEncontrados(null);
      setBusqueda('');
      router.refresh();
      return;
    }
    const r = await llamarApi<UsuarioPublico>('POST', '/usuarios/invitaciones', {
      nombre: d.get('nombre'),
      correo,
      rol: d.get('rol'),
    });
    setCargando(false);
    if (!r.ok) return setError(r.error);
    setInvitada(r.datos.correo);
    formulario.reset();
    router.refresh();
  }

  if (!abierto) {
    return (
      <Boton onClick={() => setAbierto(true)} icono={<UserPlus className="size-4" />}>
        Invitar persona
      </Boton>
    );
  }

  const campos = erroresPorCampo(error);
  return (
    <div className="w-full rounded-nv border border-borde bg-superficie p-5 shadow-nv sm:p-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-base font-semibold">Invitar a una persona</h2>
        <button
          type="button"
          onClick={() => setAbierto(false)}
          className="rounded-lg p-1.5 text-tinta-tenue hover:bg-hundida hover:text-tinta"
          aria-label="Cerrar"
        >
          <X className="size-4" />
        </button>
      </div>
      <form onSubmit={enviar} className="grid gap-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-[1fr_1fr_12rem_auto] sm:items-start">
          {ficha ? (
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">Nombre</span>
              <span className="flex h-11 items-center rounded-xl border border-borde bg-hundida px-3 text-sm">
                {ficha.nombre}
              </span>
            </div>
          ) : (
            <Campo etiqueta="Nombre" name="nombre" required error={campos.nombre} />
          )}
          <Campo
            key={ficha?.id ?? 'nuevo'}
            etiqueta="Correo"
            name="correo"
            type="email"
            required
            defaultValue={ficha?.correo ?? ''}
            error={campos.correo}
          />
          <div className="grid gap-1.5">
            <label htmlFor="rol-invitacion" className="text-sm font-medium">
              Rol
            </label>
            <SelectorRol
              id="rol-invitacion"
              name="rol"
              onChange={(r) => {
                setRol(r);
                if (r !== 'cliente') setFicha(null);
              }}
            />
          </div>
          <Boton type="submit" cargando={cargando} className="sm:mt-[1.625rem]">
            Enviar invitación
          </Boton>
        </div>

        {rol === 'cliente' && (
          <div className="grid gap-2 rounded-xl border border-borde p-3">
            {ficha ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  Se liga a la ficha de <strong>{ficha.nombre}</strong>
                  {ficha.responsable ? ` (${ficha.responsable})` : ''}: al entrar verá sus{' '}
                  {ficha.suscripcionesActivas}{' '}
                  {ficha.suscripcionesActivas === 1 ? 'cuenta' : 'cuentas'}.
                </span>
                <button
                  type="button"
                  onClick={() => setFicha(null)}
                  className="text-marca hover:underline"
                >
                  Quitar
                </button>
              </div>
            ) : (
              <>
                <p className="text-sm text-tinta-suave">
                  ¿Ya es cliente? Búscalo para que al entrar vea sus cuentas. Si no, se crea una
                  ficha nueva.
                </p>
                <div className="flex gap-2">
                  <input
                    type="search"
                    aria-label="Buscar cliente"
                    value={busqueda}
                    onChange={(e) => setBusqueda(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void buscar();
                      }
                    }}
                    placeholder="Nombre, correo, número o responsable"
                    className="h-10 min-w-0 flex-1 rounded-xl border border-borde bg-hundida px-3 text-sm"
                  />
                  <Boton
                    type="button"
                    tamano="sm"
                    variante="secundario"
                    icono={<Search className="size-4" />}
                    cargando={buscando}
                    disabled={busqueda.trim().length < 2}
                    onClick={() => void buscar()}
                  >
                    Buscar
                  </Boton>
                </div>
                {encontrados && encontrados.length === 0 && (
                  <p className="text-xs text-tinta-tenue">No hay clientes con ese dato.</p>
                )}
                {encontrados && encontrados.length > 0 && (
                  <ul className="grid max-h-60 gap-1 overflow-y-auto">
                    {encontrados.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          disabled={c.tieneAcceso}
                          onClick={() => setFicha(c)}
                          className="w-full rounded-lg border border-borde px-3 py-2 text-left text-sm hover:border-marca disabled:opacity-50"
                        >
                          <span className="block font-medium">{c.nombre}</span>
                          <span className="block text-xs text-tinta-tenue">
                            {[
                              c.responsable,
                              c.correo,
                              `${c.suscripcionesActivas} activas`,
                              c.tieneAcceso ? 'Ya tiene acceso' : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        )}
      </form>
      <div className="mt-4 grid gap-2">
        {error && !error.campos && <Alerta tono="peligro">{error.mensaje}</Alerta>}
        {invitada && (
          <Alerta tono="exito">
            Enviamos la invitación a {invitada}. El enlace vence en 72 horas.
          </Alerta>
        )}
      </div>
    </div>
  );
}
