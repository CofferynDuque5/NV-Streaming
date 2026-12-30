'use client';

import {
  type ClienteResumen,
  esTitular,
  type MetodoCobroPublico,
  type Moneda,
  MONEDAS,
  type PerfilCuentaPublico,
  type PlanPublico,
  type ResultadoAltaPerfil,
  TEXTOS_PLATAFORMA,
  type TipoPlataforma,
} from '@nv/shared';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { type ErrorLlamada, erroresPorCampo, llamarApi } from '@/lib/api-cliente';
import { claveDia } from '@/lib/formato';
import { recienAsignados } from './piezas';

/** Lo que el alta necesita de la cuenta. */
export interface DatosAlta {
  servicioId: string;
  /** Próximo cobro de la cuenta («AAAA-MM-DD»): avisa si vence antes que el cliente. */
  facturaEn: string | null;
  /** Puede registrar el pago (entra en Caja). */
  puedeCobrar: boolean;
  /** Puede crear clientes nuevos. */
  puedeCrearCliente: boolean;
}

export type Canal = 'whatsapp' | 'telegram' | 'correo';

/** «AAAA-MM-DD» más n meses (sin pasar del último día del mes). */
export function sumarMeses(dia: string, n: number): string {
  const [a, m, d] = dia.split('-').map(Number) as [number, number, number];
  const base = new Date(Date.UTC(a, m - 1 + n, 1));
  const ultimo = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  base.setUTCDate(Math.min(d, ultimo));
  return base.toISOString().slice(0, 10);
}

/** Precio de un mes del plan en una moneda (los planes de días se pasan a 30 días). */
export function precioMes(plan: PlanPublico, moneda: Moneda): string {
  const p = plan.precios[moneda]?.precio ?? (moneda === 'USD' ? plan.precioUsd : null);
  if (!p) return '';
  const meses = plan.duracionUnidad === 'mes' ? plan.duracionCantidad : plan.duracionCantidad / 30;
  return (Number(p) / Math.max(meses, 1 / 30)).toFixed(2);
}

export interface PropsAlta {
  cuentaId: string;
  perfil: PerfilCuentaPublico;
  tipo: TipoPlataforma;
  datos: DatosAlta;
}

/** Estado y acciones de «Agregar cliente»: los tres pasos, sus listas y el envío. */
export function useAltaPerfil({ cuentaId, perfil, tipo, datos }: PropsAlta) {
  const textos = TEXTOS_PLATAFORMA[tipo];
  const conMiembro = tipo === 'familiar' && !esTitular(tipo, perfil.numero);
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [paso, setPaso] = useState(0);
  const [hoy, setHoy] = useState('');
  // Paso 1
  const [lugar, setLugar] = useState('alquiler');
  const [usuarioMiembro, setUsuarioMiembro] = useState('');
  const [claveMiembro, setClaveMiembro] = useState('');
  // Paso 2
  const [modoCliente, setModoCliente] = useState('existente');
  const [busqueda, setBusqueda] = useState('');
  const [clientes, setClientes] = useState<ClienteResumen[] | null>(null);
  const [clienteElegido, setClienteElegido] = useState<ClienteResumen | null>(null);
  const [nombre, setNombre] = useState('');
  const [canal, setCanal] = useState<Canal>('whatsapp');
  const [contacto, setContacto] = useState('');
  const [aceptaWhatsapp, setAceptaWhatsapp] = useState(true);
  // Paso 3
  const [planes, setPlanes] = useState<PlanPublico[] | null>(null);
  const [metodos, setMetodos] = useState<MetodoCobroPublico[]>([]);
  const [planId, setPlanId] = useState('');
  const [plazo, setPlazo] = useState('1');
  const [fecha, setFecha] = useState('');
  const [moneda, setMoneda] = useState<Moneda>('USD');
  const [precio, setPrecio] = useState('');
  const [metodoId, setMetodoId] = useState('');
  const [referencia, setReferencia] = useState('');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<ErrorLlamada | null>(null);
  const campos = erroresPorCampo(error);

  const plan = planes?.find((p) => p.id === planId) ?? null;
  const exacta = plazo === 'fecha';
  const meses = exacta ? 1 : Number(plazo);
  const vence = exacta ? fecha : hoy ? sumarMeses(hoy, meses) : '';
  const total = Number(precio || 0) * meses;
  const metodosMoneda = metodos.filter((m) => m.moneda === moneda);
  const monedas = plan
    ? MONEDAS.filter((m) => plan.precios[m] || m === 'USD')
    : (['USD'] as Moneda[]);
  const cuentaAntes = Boolean(datos.facturaEn && vence && datos.facturaEn < vence);

  function elegirPlan(p: PlanPublico | undefined, m: Moneda) {
    setPlanId(p?.id ?? '');
    setPrecio(p ? precioMes(p, m) : '');
  }

  async function buscarClientes(texto: string) {
    const q = new URLSearchParams({ porPagina: '8' });
    if (texto.trim()) q.set('busqueda', texto.trim());
    const r = await llamarApi<{ elementos: ClienteResumen[] }>('GET', `/clientes?${q}`);
    setClientes(r.ok ? r.datos.elementos : []);
  }

  async function abrir() {
    setAbierto(true);
    setPaso(0);
    setError(null);
    setHoy(claveDia(new Date().toISOString()));
    void buscarClientes('');
    const [rp, rm] = await Promise.all([
      llamarApi<PlanPublico[]>('GET', `/catalogo/planes?servicioId=${datos.servicioId}`),
      datos.puedeCobrar
        ? llamarApi<MetodoCobroPublico[]>('GET', '/pagos/metodos')
        : Promise.resolve(null),
    ]);
    const lista = rp.ok ? rp.datos.filter((p) => p.activo && p.tipo === 'suscripcion') : [];
    setPlanes(lista);
    if (rm?.ok) setMetodos(rm.datos);
    elegirPlan(lista[0], 'USD');
  }

  function cerrar() {
    setAbierto(false);
    setClienteElegido(null);
    setNombre('');
    setContacto('');
    setUsuarioMiembro('');
    setClaveMiembro('');
    setReferencia('');
    setMetodoId('');
  }

  function puedeSeguir(): string | null {
    if (paso === 0 && conMiembro && lugar === 'plan' && !usuarioMiembro.trim()) {
      return 'Escribe el correo con el que el cliente se une al plan.';
    }
    if (paso === 1) {
      if (modoCliente === 'existente' && !clienteElegido) return 'Elige un cliente de la lista.';
      if (modoCliente === 'nuevo' && !nombre.trim()) return 'Escribe el nombre del cliente.';
    }
    return null;
  }

  async function guardar() {
    setCargando(true);
    setError(null);
    const valor = contacto.trim();
    const r = await llamarApi<ResultadoAltaPerfil>(
      'POST',
      `/cuentas/${cuentaId}/perfiles/${perfil.id}/alta`,
      {
        ...(modoCliente === 'existente'
          ? { clienteId: clienteElegido?.id }
          : {
              clienteNuevo: {
                nombre: nombre.trim(),
                ...(valor && canal === 'whatsapp' ? { whatsapp: valor, aceptaWhatsapp } : {}),
                ...(valor && canal === 'telegram' ? { telegram: valor } : {}),
                ...(valor && canal === 'correo' ? { correo: valor } : {}),
              },
            }),
        planId,
        ...(exacta ? { vence: fecha } : { meses }),
        precio: precio || '0',
        moneda,
        ...(metodoId ? { metodoCobroId: metodoId } : {}),
        ...(metodoId && referencia.trim() ? { referenciaExterna: referencia.trim() } : {}),
        ...(conMiembro && lugar === 'plan'
          ? {
              usuarioMiembro: usuarioMiembro.trim(),
              ...(claveMiembro ? { claveMiembro } : {}),
            }
          : {}),
      },
    );
    setCargando(false);
    if (!r.ok) {
      setError(r.error);
      const c = Object.keys(r.error.campos ?? {});
      if (c.some((k) => k.startsWith('clienteNuevo') || k === 'clienteId')) setPaso(1);
      else if (c.some((k) => k.includes('Miembro'))) setPaso(0);
      return;
    }
    // El mensaje con los datos se abre solo al refrescar (si hay permiso para verlo).
    recienAsignados.add(perfil.id);
    cerrar();
    router.refresh();
  }

  const aviso = puedeSeguir();

  return {
    perfil,
    tipo,
    datos,
    textos,
    conMiembro,
    abierto,
    paso,
    setPaso,
    hoy,
    lugar,
    setLugar,
    usuarioMiembro,
    setUsuarioMiembro,
    claveMiembro,
    setClaveMiembro,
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
    cargando,
    error,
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
    buscarClientes,
    abrir,
    cerrar,
    guardar,
    aviso,
  };
}

export type Alta = ReturnType<typeof useAltaPerfil>;
