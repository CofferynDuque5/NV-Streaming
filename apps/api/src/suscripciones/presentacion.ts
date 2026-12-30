import type { CategoriaServicio, EventoSuscripcion, Plan, Suscripcion } from '@nv/db';
import {
  DATOS_ACTIVACION,
  type SuscripcionDetalle,
  type SuscripcionPublica,
  urlMedio,
} from '@nv/shared';
import { datosDeServicio } from '../catalogo/catalogo.service.js';
import type { Cifrador } from '../comun/cripto.js';
import { abrirDatosPrivados, esDatoCifrado } from '../comun/datos-cliente.js';
import { iso, numeroFactura } from '../comun/formato.js';

export const INCLUIR_SUSCRIPCION = {
  cliente: { select: { id: true, nombre: true, usuarioId: true } },
  // La última cancelación programada: si la hizo el equipo, el cliente no la revierte.
  eventos: {
    where: { tipo: 'cancelacion_programada' },
    orderBy: { creadoEn: 'desc' },
    take: 1,
    select: { tipo: true, actorId: true, creadoEn: true },
  },
  plan: {
    select: {
      id: true,
      nombre: true,
      duracionCantidad: true,
      duracionUnidad: true,
      renovable: true,
      tipo: true,
      servicio: {
        select: {
          nombre: true,
          slug: true,
          categoria: true,
          imagenId: true,
          datosRequeridos: true,
        },
      },
    },
  },
  facturas: { where: { estado: 'emitida' }, select: { id: true, numero: true }, take: 1 },
  metodoAutorizado: { select: { id: true, descripcion: true, estado: true } },
} as const;

export type SuscripcionBase = Suscripcion & {
  cliente: { id: string; nombre: string; usuarioId?: string | null };
  eventos?: Pick<EventoSuscripcion, 'tipo' | 'actorId' | 'creadoEn'>[];
  plan: Pick<
    Plan,
    'id' | 'nombre' | 'duracionCantidad' | 'duracionUnidad' | 'renovable' | 'tipo'
  > & {
    servicio: {
      nombre: string;
      slug: string;
      categoria: CategoriaServicio | null;
      imagenId: string | null;
      datosRequeridos: unknown;
    };
  };
  facturas: { id: string; numero: number }[];
  metodoAutorizado?: { id: string; descripcion: string; estado: string } | null;
};

/**
 * ¿La cancelación programada la puso el equipo (no el propio cliente)? Entonces
 * el cliente no ve «Mantener mi suscripción» ni puede revertirla.
 */
export function cancelacionDelEquipo(s: SuscripcionBase): boolean {
  if (!s.cancelarAlVencer) return false;
  const ultima = (s.eventos ?? [])
    .filter((e) => e.tipo === 'cancelacion_programada')
    .sort((a, b) => b.creadoEn.getTime() - a.creadoEn.getTime())[0];
  if (!ultima) return false;
  return !ultima.actorId || ultima.actorId !== s.cliente.usuarioId;
}

export function suscripcionPublica(s: SuscripcionBase, cifrador: Cifrador): SuscripcionPublica {
  const abierta = s.facturas[0];
  return {
    id: s.id,
    cliente: { id: s.cliente.id, nombre: s.cliente.nombre },
    plan: {
      id: s.plan.id,
      nombre: s.plan.nombre,
      servicio: s.plan.servicio.nombre,
      servicioSlug: s.plan.servicio.slug,
      categoria: s.plan.servicio.categoria,
      servicioImagen: s.plan.servicio.imagenId ? urlMedio(s.plan.servicio.imagenId) : null,
      tipo: s.plan.tipo,
      duracionCantidad: s.plan.duracionCantidad,
      duracionUnidad: s.plan.duracionUnidad,
      renovable: s.plan.renovable,
    },
    datosCliente: datosConEtiqueta(
      s.plan.servicio.datosRequeridos,
      abrirDatosPrivados(cifrador, s.clienteId, s.datosCliente),
    ),
    estado: s.estado,
    moneda: s.moneda,
    inicioEn: iso(s.inicioEn),
    venceEn: iso(s.venceEn),
    pausadaEn: iso(s.pausadaEn),
    cancelarAlVencer: s.cancelarAlVencer,
    cancelacionDelEquipo: cancelacionDelEquipo(s),
    canceladaEn: iso(s.canceladaEn),
    creadoEn: iso(s.creadoEn)!,
    facturaAbierta: abierta ? { id: abierta.id, numero: numeroFactura(abierta.numero) } : null,
    cobroAutomatico:
      s.metodoAutorizado?.estado === 'activo'
        ? { metodoId: s.metodoAutorizado.id, descripcion: s.metodoAutorizado.descripcion }
        : null,
    gestionadaPorRevendedor: s.revendedorId !== null,
    precioAcordadoUsd: s.precioUsd ? s.precioUsd.toFixed(2) : null,
    motivoSuspension:
      s.estado === 'suspendida' || s.estado === 'vencida' ? s.motivoSuspension : null,
  };
}

export function suscripcionDetalle(
  s: Omit<SuscripcionBase, 'eventos'> & {
    eventos: (EventoSuscripcion & { actor: { id: string; nombre: string } | null })[];
  },
  cifrador: Cifrador,
): SuscripcionDetalle {
  return {
    ...suscripcionPublica(s, cifrador),
    eventos: s.eventos.map((e) => ({
      id: e.id,
      tipo: e.tipo,
      actor: e.actor,
      motivo: e.motivo,
      creadoEn: iso(e.creadoEn)!,
    })),
  };
}

/** Valores que escribió el cliente (ya abiertos), con el nombre de cada dato (los que ya no pide el servicio, con su clave). */
export function datosConEtiqueta(
  pedidos: unknown,
  valores: Record<string, string>,
): { etiqueta: string; valor: string }[] {
  const lista = [...datosDeServicio(pedidos), ...DATOS_ACTIVACION];
  const nombres = new Map(lista.map((d) => [d.clave, d.etiqueta]));
  // En el orden en que se piden (la base no guarda el orden de las claves).
  const orden = (clave: string) => {
    const i = lista.findIndex((d) => d.clave === clave);
    return i < 0 ? lista.length : i;
  };
  return Object.entries(valores)
    .filter(([, valor]) => valor !== '')
    .sort(([a], [b]) => orden(a) - orden(b))
    .map(([clave, valor]) => ({
      etiqueta: nombres.get(clave) ?? clave,
      // La contraseña de la cuenta del cliente solo se ve con «Ver datos» (permiso y auditoría).
      valor: esDatoCifrado(valor) ? '•••••• (guardada cifrada)' : valor,
    }));
}
