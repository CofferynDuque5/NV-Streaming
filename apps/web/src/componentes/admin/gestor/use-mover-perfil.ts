'use client';

import {
  type DestinoMover,
  esTitular,
  generarClave,
  type PerfilCuentaPublico,
  TEXTOS_PLATAFORMA,
  type TipoPlataforma,
} from '@nv/shared';
import { useState } from 'react';
import { type ErrorLlamada, llamarApi } from '@/lib/api-cliente';
import { useAccion } from '../piezas';
import { recienAsignados } from './piezas';

export type OpcionMover = 'perfil' | 'individual' | 'alquiler' | 'cupo' | 'correo_cliente';

/** Las opciones de «Mover» de cada tipo de plataforma, con sus nombres del Gestor. */
const OPCIONES_MOVER: Record<TipoPlataforma, { opcion: OpcionMover; nombre: string }[]> = {
  perfiles: [
    { opcion: 'perfil', nombre: 'Perfil de una cuenta completa' },
    { opcion: 'individual', nombre: 'Cuenta individual' },
  ],
  familiar: [
    { opcion: 'alquiler', nombre: 'Alquiler' },
    { opcion: 'cupo', nombre: 'Cupo de una cuenta principal' },
    { opcion: 'correo_cliente', nombre: 'Correo del cliente' },
  ],
  correo: [
    { opcion: 'alquiler', nombre: 'Alquiler' },
    { opcion: 'correo_cliente', nombre: 'Correo del cliente' },
  ],
};

/** Qué lugares libres de una cuenta sirven para cada opción. */
function lugaresPara(d: DestinoMover, opcion: OpcionMover, tipo: TipoPlataforma) {
  const individual = d.individual ?? d.modo === 'completa';
  return d.perfiles.filter((p) => {
    const titular = esTitular(tipo, p.numero);
    if (opcion === 'perfil') return !individual;
    if (opcion === 'individual') return individual;
    if (opcion === 'alquiler') return tipo === 'correo' || individual || titular;
    if (opcion === 'cupo') return !individual && !titular;
    return false;
  });
}

export interface PropsMover {
  cuentaId: string;
  perfil: PerfilCuentaPublico;
  tipo: TipoPlataforma;
  /** Para «Correo del cliente» (crear su cuenta individual). Sin él no se ofrece. */
  servicioId?: string | undefined;
  /** Correo de la cuenta donde está ahora (si se puede ver). */
  correoActual?: string | null | undefined;
}

/** Estado y acciones de «Mover»: destinos libres, opción elegida y envío. */
export function useMoverPerfil({ cuentaId, perfil, tipo, servicioId, correoActual }: PropsMover) {
  const [abierto, setAbierto] = useState(false);
  const [destinos, setDestinos] = useState<DestinoMover[] | null>(null);
  const [errorLista, setErrorLista] = useState<string | null>(null);
  const [elegido, setElegido] = useState<string | null>(null);
  const [filtro, setFiltro] = useState('');
  const [hoy, setHoy] = useState(0);
  const opciones = OPCIONES_MOVER[tipo].filter(
    (o) => o.opcion !== 'correo_cliente' || Boolean(servicioId),
  );
  const [opcion, setOpcion] = useState<OpcionMover>(opciones[0]!.opcion);
  const [correoCliente, setCorreoCliente] = useState('');
  const [claveCliente, setClaveCliente] = useState('');
  const [correoMiembro, setCorreoMiembro] = useState('');
  const [claveMiembro, setClaveMiembro] = useState('');
  const [errorCrear, setErrorCrear] = useState<ErrorLlamada | null>(null);
  const [creando, setCreando] = useState(false);
  const { cargando, error, ejecutar } = useAccion();
  const textos = TEXTOS_PLATAFORMA[tipo];
  const ocupado = cargando || creando;

  async function abrir() {
    setAbierto(true);
    setHoy(Date.now());
    setDestinos(null);
    setErrorLista(null);
    setElegido(null);
    setErrorCrear(null);
    setOpcion(opciones[0]!.opcion);
    const r = await llamarApi<DestinoMover[]>(
      'GET',
      `/cuentas/${cuentaId}/perfiles/${perfil.id}/destinos`,
    );
    if (r.ok) setDestinos(r.datos);
    else setErrorLista(r.error.mensaje);
  }

  async function moverA(destinoPerfilId: string, extra: Record<string, unknown>) {
    // El mensaje con los datos nuevos se abre solo al volver.
    recienAsignados.add(destinoPerfilId);
    const r = await ejecutar('POST', `/cuentas/${cuentaId}/perfiles/${perfil.id}/mover`, {
      destinoPerfilId,
      ...extra,
    });
    if (r) setAbierto(false);
    else recienAsignados.delete(destinoPerfilId);
  }

  async function mover() {
    if (opcion === 'correo_cliente') {
      if (!servicioId) return;
      setCreando(true);
      setErrorCrear(null);
      const rc = await llamarApi<{ id: string; listaPerfiles: { id: string }[] }>(
        'POST',
        '/cuentas',
        {
          servicioId,
          usuario: correoCliente.trim(),
          clave: claveCliente || generarClave(16),
          modo: 'completa',
          perfiles: 1,
          proveedor: 'Correo del cliente',
          notas: 'Activación en el correo del cliente (no se le paga a un proveedor).',
        },
      );
      setCreando(false);
      if (!rc.ok) return setErrorCrear(rc.error);
      await moverA(rc.datos.listaPerfiles[0]!.id, { soloCliente: true });
      return;
    }
    if (!elegido) return;
    await moverA(
      elegido,
      opcion === 'alquiler'
        ? { soloCliente: true }
        : opcion === 'cupo' && correoMiembro.trim()
          ? {
              usuarioMiembro: correoMiembro.trim(),
              ...(claveMiembro ? { claveMiembro } : {}),
            }
          : {},
    );
  }

  const q = filtro.trim().toLowerCase();
  const visibles = (destinos ?? [])
    .map((d) => ({ d, libres: lugaresPara(d, opcion, tipo) }))
    .filter(
      ({ d, libres }) =>
        libres.length > 0 && (!q || (d.correo ?? d.pista).toLowerCase().includes(q)),
    );
  const contar = (o: OpcionMover) =>
    (destinos ?? []).reduce((n, d) => n + lugaresPara(d, o, tipo).length, 0);
  const dias = (f: string | null) =>
    f ? Math.round((new Date(`${f}T00:00:00Z`).getTime() - hoy) / 86_400_000) : null;
  const faltaMiembro =
    opcion === 'cupo' && !perfil.tieneMiembro && !correoMiembro.trim() && Boolean(elegido);
  const listo =
    opcion === 'correo_cliente'
      ? /^\S+@\S+\.\S+$/.test(correoCliente.trim())
      : Boolean(elegido) && !faltaMiembro;
  const ahora = `${correoActual ?? 'Esta cuenta'} · ${
    tipo === 'perfiles' ? `${textos.lugar} ${perfil.numero}` : perfil.nombre
  }${perfil.tieneMiembro ? ' · unido a un plan con su correo' : ''}`;

  return {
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
    cargando,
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
  };
}
