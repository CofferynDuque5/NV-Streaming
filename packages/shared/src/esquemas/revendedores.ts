/** Esquemas de entrada del programa de revendedores (fase 2). */
import { z } from 'zod';
import { MAX_DIAS_CREDITO } from '../credito-revendedor.js';
import { PAIS_PRINCIPAL } from '../monedas.js';
import {
  correoSchema,
  nombreSchema,
  paginacionSchema,
  parcialSinDefectos,
  textoOpcional,
  uuidSchema,
} from './comunes.js';
import { paisSchema, telefonoSchema } from './clientes.js';
import { reportarPagoSchema } from './cobros.js';
import { monedaSchema, montoSchema } from './dinero.js';

export const ESTADOS_REVENDEDOR = ['solicitud', 'aprobado', 'rechazado', 'suspendido'] as const;
export type EstadoRevendedor = (typeof ESTADOS_REVENDEDOR)[number];
export const ESTADOS_RECARGA = ['en_revision', 'confirmada', 'rechazada'] as const;
export type EstadoRecarga = (typeof ESTADOS_RECARGA)[number];
export const TIPOS_MOVIMIENTO_SALDO = [
  'recarga',
  'compra',
  'reembolso',
  'ajuste',
  'credito',
  'pago_credito',
] as const;
export type TipoMovimientoSaldo = (typeof TIPOS_MOVIMIENTO_SALDO)[number];
export const TIPOS_COMPRA = ['alta', 'renovacion'] as const;
export type TipoCompra = (typeof TIPOS_COMPRA)[number];
export const ESTADOS_COMPRA = ['completada', 'reembolsada'] as const;
export type EstadoCompra = (typeof ESTADOS_COMPRA)[number];

/** Vacío o ausente → `undefined` (campo opcional al crear). */
const opcional = <T extends z.ZodType>(s: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), s.optional());

const motivo = z
  .string({ error: 'Indica el motivo.' })
  .trim()
  .min(3, 'Indica el motivo.')
  .max(500, 'El motivo es demasiado largo.');

// ── Solicitud ────────────────────────────────────────────────────────────────

/** Lo que escribe un cliente al pedir ser revendedor. */
export const solicitudRevendedorSchema = z.object({
  nombreComercial: z
    .string({ error: 'Escribe el nombre de tu negocio.' })
    .trim()
    .min(2, 'Escribe el nombre de tu negocio.')
    .max(120, 'El nombre es demasiado largo.'),
  documento: opcional(z.string().trim().max(40, 'El documento es demasiado largo.')),
  telefono: opcional(telefonoSchema),
  pais: paisSchema.default(PAIS_PRINCIPAL),
  mensaje: textoOpcional(1000),
});
export type SolicitudRevendedorEntrada = z.infer<typeof solicitudRevendedorSchema>;

// ── Gestión (administración) ─────────────────────────────────────────────────

/** Compras por día; vacío o `null` quita el límite. */
const limiteDiarioSchema = z.preprocess(
  (v) => (v === '' ? null : v),
  z.coerce
    .number({ error: 'Escribe un número entero.' })
    .int('Escribe un número entero.')
    .min(1, 'Mínimo 1 compra por día.')
    .max(10_000, 'Máximo 10 000 compras por día.')
    .nullable(),
);

export const aprobarRevendedorSchema = z.object({
  nivelId: uuidSchema,
  limiteDiarioCompras: limiteDiarioSchema.optional(),
});
export type AprobarRevendedorEntrada = z.infer<typeof aprobarRevendedorSchema>;

/**
 * Crea la ficha (aprobada) de alguien que ya tiene el rol Revendedor pero entró por una
 * invitación de Equipo y usuarios, sin pasar por la solicitud.
 */
export const completarFichaRevendedorSchema = z.object({
  nombreComercial: z
    .string({ error: 'Escribe el nombre del negocio.' })
    .trim()
    .min(2, 'Escribe el nombre del negocio.')
    .max(120, 'El nombre es demasiado largo.'),
  telefono: opcional(telefonoSchema),
  nivelId: uuidSchema,
  limiteDiarioCompras: limiteDiarioSchema.optional(),
});
export type CompletarFichaRevendedorEntrada = z.infer<typeof completarFichaRevendedorSchema>;

/** Cuenta con rol Revendedor que todavía no tiene ficha. */
export interface RevendedorSinFicha {
  usuarioId: string;
  nombre: string;
  correo: string;
  creadoEn: string;
}

export const actualizarRevendedorSchema = z
  .object({
    nivelId: uuidSchema.optional(),
    limiteDiarioCompras: limiteDiarioSchema.optional(),
  })
  .refine((v) => v.nivelId !== undefined || v.limiteDiarioCompras !== undefined, {
    error: 'Indica el nivel o el límite diario.',
  });
export type ActualizarRevendedorEntrada = z.infer<typeof actualizarRevendedorSchema>;

export const motivoRevendedorSchema = z.object({ motivo });

export const listarRevendedoresSchema = paginacionSchema.extend({
  estado: z.enum(ESTADOS_REVENDEDOR).optional(),
  busqueda: z.string().trim().max(120).optional(),
});
export type ListarRevendedoresEntrada = z.infer<typeof listarRevendedoresSchema>;

// ── Niveles y precios mayoristas ─────────────────────────────────────────────

export const nivelRevendedorSchema = z.object({
  nombre: z.string().trim().min(2, 'Escribe el nombre del nivel.').max(60),
  descripcion: textoOpcional(300),
  requisito: textoOpcional(200),
  beneficios: z
    .array(z.string().trim().min(1).max(120, 'Cada beneficio puede tener hasta 120 letras.'))
    .max(12, 'Hasta 12 beneficios por nivel.')
    .default([]),
  orden: z.coerce.number().int().min(0).max(999).default(0),
  /** Crédito de cada revendedor del nivel, en USD. 0 = sin crédito. */
  creditoUsd: z
    .union([z.string(), z.number()], { error: 'Escribe un monto válido.' })
    .transform((v) => String(v).trim().replace(',', '.') || '0')
    .pipe(z.string().regex(/^\d{1,6}(\.\d{1,2})?$/, 'Escribe un monto válido, o 0 para no darlo.'))
    .default('0'),
  creditoDias: z.coerce
    .number({ error: `Escribe entre 1 y ${MAX_DIAS_CREDITO} días.` })
    .int(`Escribe entre 1 y ${MAX_DIAS_CREDITO} días.`)
    .min(1, `Escribe entre 1 y ${MAX_DIAS_CREDITO} días.`)
    .max(MAX_DIAS_CREDITO, `Escribe entre 1 y ${MAX_DIAS_CREDITO} días.`)
    .default(MAX_DIAS_CREDITO),
  activo: z.boolean().default(true),
});
export type NivelRevendedorEntrada = z.infer<typeof nivelRevendedorSchema>;
export const actualizarNivelRevendedorSchema = parcialSinDefectos(nivelRevendedorSchema);
export type ActualizarNivelRevendedorEntrada = z.infer<typeof actualizarNivelRevendedorSchema>;

/** Precio de un plan para un nivel. `null` lo quita (el plan deja de venderse a ese nivel). */
export const precioMayoristaSchema = z.object({
  planId: uuidSchema,
  nivelId: uuidSchema,
  precioUsd: montoSchema.nullable(),
});
export type PrecioMayoristaEntrada = z.infer<typeof precioMayoristaSchema>;

// ── Saldo ────────────────────────────────────────────────────────────────────

/** Máximo de servicios por renovación en lote. */
export const MAXIMO_LOTE_RENOVACIONES = 50;

/**
 * Recarga que reporta el revendedor (el comprobante llega aparte, en el mismo
 * formulario). `renovarIds`: servicios de su cartera que se renuevan solos con
 * ese saldo cuando el equipo confirme la recarga (en el formulario, separados por coma).
 */
export const reportarRecargaSchema = reportarPagoSchema.extend({
  moneda: monedaSchema,
  renovarIds: z.preprocess(
    (v) =>
      typeof v === 'string'
        ? v
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : v,
    z
      .array(uuidSchema)
      .max(
        MAXIMO_LOTE_RENOVACIONES,
        `Renueva hasta ${MAXIMO_LOTE_RENOVACIONES} servicios a la vez.`,
      )
      .refine((ids) => new Set(ids).size === ids.length, 'Un servicio está repetido.')
      .optional(),
  ),
});
export type ReportarRecargaEntrada = z.infer<typeof reportarRecargaSchema>;

export const confirmarRecargaSchema = z.object({
  montoRecibido: montoSchema,
  notas: z.string().trim().max(500).optional(),
});
export type ConfirmarRecargaEntrada = z.infer<typeof confirmarRecargaSchema>;

export const rechazarRecargaSchema = z.object({
  motivo: z
    .string()
    .trim()
    .min(3, 'Explica al revendedor por qué se rechaza.')
    .max(500, 'El motivo es demasiado largo.'),
});

export const listarRecargasSchema = paginacionSchema.extend({
  estado: z.enum(ESTADOS_RECARGA).optional(),
  revendedorId: uuidSchema.optional(),
});
export type ListarRecargasEntrada = z.infer<typeof listarRecargasSchema>;

/** Importe en USD con signo (positivo suma, negativo resta), distinto de cero. */
export const montoConSignoSchema = z
  .union([z.string(), z.number()], { error: 'Escribe un importe válido.' })
  .transform((v) => String(v).trim().replace(/\s/g, '').replace(',', '.'))
  .pipe(
    z
      .string()
      .regex(/^[+-]?\d{1,12}(\.\d{1,2})?$/, 'Escribe un importe válido (hasta 2 decimales).')
      .refine((v) => Number(v) !== 0, 'El ajuste no puede ser cero.')
      .transform((v) => v.replace(/^\+/, '')),
  );

export const ajusteSaldoSchema = z.object({ montoUsd: montoConSignoSchema, motivo });
export type AjusteSaldoEntrada = z.infer<typeof ajusteSaldoSchema>;

/** Movimientos del libro mayor, opcionalmente de un solo tipo. */
export const listarMovimientosSchema = paginacionSchema.extend({
  tipo: z.enum(TIPOS_MOVIMIENTO_SALDO).optional(),
});
export type ListarMovimientosEntrada = z.infer<typeof listarMovimientosSchema>;

// ── Compras ──────────────────────────────────────────────────────────────────

/** La genera el panel por cada intento de compra: repetirla no vuelve a cobrar. */
export const claveIdempotenciaSchema = z
  .string({ error: 'Falta la clave de la compra.' })
  .trim()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, 'La clave de la compra no es válida.');

/** Si el saldo no alcanza, lo que falta sale de su línea de crédito (ya aceptada). */
const usarCredito = z.boolean().optional();

/** Cliente final nuevo de la cartera del revendedor. */
export const clienteCarteraSchema = z.object({
  nombre: nombreSchema,
  correo: opcional(correoSchema),
  whatsapp: opcional(telefonoSchema),
  documento: opcional(z.string().trim().max(40, 'El documento es demasiado largo.')),
  pais: paisSchema.default(PAIS_PRINCIPAL),
});
export type ClienteCarteraEntrada = z.infer<typeof clienteCarteraSchema>;

const compraAltaSchema = z.object({
  tipo: z.literal('alta'),
  planId: uuidSchema,
  /** Cliente que ya está en la cartera... */
  clienteId: opcional(uuidSchema),
  /** ...o uno nuevo. Exactamente uno de los dos. */
  cliente: clienteCarteraSchema.optional(),
  claveIdempotencia: claveIdempotenciaSchema,
  usarCredito,
});

const compraRenovacionSchema = z.object({
  tipo: z.literal('renovacion'),
  suscripcionId: uuidSchema,
  claveIdempotencia: claveIdempotenciaSchema,
  usarCredito,
});

export const comprarSchema = z
  .discriminatedUnion('tipo', [compraAltaSchema, compraRenovacionSchema], {
    error: 'Elige si es un alta o una renovación.',
  })
  .superRefine((v, ctx) => {
    if (v.tipo !== 'alta') return;
    const cuantos = (v.clienteId ? 1 : 0) + (v.cliente ? 1 : 0);
    if (cuantos !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['clienteId'],
        message: 'Elige un cliente de tu cartera o registra uno nuevo.',
      });
    }
  });
export type ComprarEntrada = z.infer<typeof comprarSchema>;

export const listarComprasSchema = paginacionSchema.extend({
  estado: z.enum(ESTADOS_COMPRA).optional(),
  clienteId: uuidSchema.optional(),
});
export type ListarComprasEntrada = z.infer<typeof listarComprasSchema>;

/**
 * Cartera del revendedor. `filtro`: `por_vencer` (algún servicio activo vence
 * en 7 días o menos) o `atrasados` (alguno en gracia, vencido o suspendido).
 */
export const FILTROS_CARTERA = ['por_vencer', 'atrasados'] as const;
export type FiltroCartera = (typeof FILTROS_CARTERA)[number];
/**
 * Orden de la cartera (lo calcula la API sobre toda la cartera, no solo la
 * página): nombre, próximo vencimiento, total comprado, última venta o
 * servicios activos. Sin `dir`, los totales y fechas de venta van de mayor a
 * menor y el resto de menor a mayor.
 */
export const ORDENES_CARTERA = ['nombre', 'vence', 'total', 'ultima', 'servicios'] as const;
export type OrdenCartera = (typeof ORDENES_CARTERA)[number];
export const listarCarteraSchema = paginacionSchema.extend({
  busqueda: z.string().trim().max(120).optional(),
  filtro: z.enum(FILTROS_CARTERA).optional(),
  orden: z.enum(ORDENES_CARTERA).default('nombre'),
  dir: z.enum(['asc', 'desc']).optional(),
});
export type ListarCarteraEntrada = z.infer<typeof listarCarteraSchema>;

// ── Ventas (lo que el revendedor compró con su saldo) ────────────────────────

/** Periodo de las cifras de ventas: hoy (Venezuela), últimos 7 o 30 días. */
export const PERIODOS_VENTAS = ['hoy', '7', '30'] as const;
export type PeriodoVentas = (typeof PERIODOS_VENTAS)[number];
export const resumenVentasSchema = z.object({
  periodo: z.enum(PERIODOS_VENTAS).default('30'),
});
export type ResumenVentasEntrada = z.infer<typeof resumenVentasSchema>;

/** `todas`, solo activaciones (`alta`), solo renovaciones o solo las reembolsadas. */
export const FILTROS_VENTAS = ['todas', 'alta', 'renovacion', 'reembolsada'] as const;
export type FiltroVentas = (typeof FILTROS_VENTAS)[number];
export const listarVentasSchema = paginacionSchema.extend({
  periodo: z.enum(PERIODOS_VENTAS).default('30'),
  tipo: z.enum(FILTROS_VENTAS).default('todas'),
});
export type ListarVentasEntrada = z.infer<typeof listarVentasSchema>;

// ── Renovaciones ─────────────────────────────────────────────────────────────

/**
 * `urgentes`: vencidos, en gracia o suspendidos, o que vencen en 7 días o
 * menos; `atrasados`: solo vencidos, en gracia o suspendidos; `todos`: todo lo
 * que se puede renovar.
 */
export const FILTROS_RENOVACIONES = ['urgentes', 'atrasados', 'todos'] as const;
export type FiltroRenovaciones = (typeof FILTROS_RENOVACIONES)[number];
export const listarRenovacionesSchema = z.object({
  filtro: z.enum(FILTROS_RENOVACIONES).default('urgentes'),
});
export type ListarRenovacionesEntrada = z.infer<typeof listarRenovacionesSchema>;

/**
 * Renueva varios servicios de una vez (todo o nada). La clave es más corta que
 * la de una compra porque cada renovación usa `<clave>-<posición>`.
 */
export const renovarLoteSchema = z.object({
  usarCredito,
  suscripcionIds: z
    .array(uuidSchema, { error: 'Elige los servicios que quieres renovar.' })
    .min(1, 'Elige al menos un servicio.')
    .max(MAXIMO_LOTE_RENOVACIONES, `Renueva hasta ${MAXIMO_LOTE_RENOVACIONES} servicios a la vez.`)
    .refine((ids) => new Set(ids).size === ids.length, 'Un servicio está repetido.'),
  claveIdempotencia: z
    .string({ error: 'Falta la clave de la renovación.' })
    .trim()
    .regex(/^[A-Za-z0-9_-]{8,56}$/, 'La clave de la renovación no es válida.'),
});
export type RenovarLoteEntrada = z.infer<typeof renovarLoteSchema>;

/** Renovar servicios de la cartera pagando en línea (Binance Pay, PayPal…). */
export const pagarRenovacionEnLineaSchema = z.object({
  suscripcionIds: renovarLoteSchema.shape.suscripcionIds,
  metodoCobroId: uuidSchema,
});
export type PagarRenovacionEnLineaEntrada = z.infer<typeof pagarRenovacionEnLineaSchema>;

/** Método en línea con el que el revendedor puede pagar una renovación. */
export interface MetodoEnLineaRevendedor {
  metodoCobroId: string;
  nombre: string;
  pasarela: string;
  moneda: string;
}

export const reembolsarCompraSchema = z.object({ motivo });

/**
 * Inicio del día en Venezuela (UTC−4, sin horario de verano), que es cuando se
 * reinicia el límite diario de compras.
 */
export function inicioDiaVenezuela(ahora = new Date()): Date {
  const desfase = 4 * 3600_000;
  const local = new Date(ahora.getTime() - desfase);
  return new Date(
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + desfase,
  );
}

/**
 * Número de WhatsApp como se pegaba en el Gestor: sin +, espacios, guiones, paréntesis
 * ni puntos («+58 412-123.45.67» → «584121234567»). Un @usuario de Telegram, un correo
 * o un texto que no queda en puros dígitos se devuelve igual.
 */
export function formatoContactoGestor(valor: string): string {
  const s = valor.trim();
  if (!s || s.includes('@') || /^[a-zA-Z][a-zA-Z0-9_.]+$/.test(s)) return s;
  const limpio = s.replace(/[+\s\-().]/g, '');
  return /^\d+$/.test(limpio) ? limpio : s;
}

/** Usuario de Telegram sin @ ni t.me/, en minúsculas, para comparar. */
export const usuarioTelegramComparable = (valor: string) =>
  valor
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^(t|telegram)\.me\//i, '')
    .replace(/^@/, '')
    .toLowerCase();

const whatsappVinculo = z
  .string()
  .trim()
  .transform(formatoContactoGestor)
  .pipe(
    z
      .string()
      .regex(/^\d{8,15}$/, 'Escribe el WhatsApp con código de país, sin + (p. ej. 584121234567).'),
  );

const telegramVinculo = z
  .string()
  .trim()
  .transform(usuarioTelegramComparable)
  .pipe(
    z.string().regex(/^[a-z][a-z0-9_]{3,31}$/, 'Escribe el usuario de Telegram (p. ej. @maria_p).'),
  );

/**
 * Trae a la cartera del revendedor sus clientes del Gestor, como el Gestor los reconocía:
 * por el «responsable» (sin importar mayúsculas), por el número de WhatsApp o por el
 * usuario de Telegram que tienen como contacto. `aplicar: false` solo cuenta (vista previa).
 */
export const vincularResponsableSchema = z
  .object({
    responsables: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
    whatsapps: z.array(whatsappVinculo).max(5).default([]),
    telegrams: z.array(telegramVinculo).max(5).default([]),
    aplicar: z.boolean().default(false),
  })
  .refine(
    (e) => e.responsables.length + e.whatsapps.length + e.telegrams.length > 0,
    'Elige un responsable o escribe su WhatsApp o su Telegram.',
  );
export type VincularResponsableEntrada = z.infer<typeof vincularResponsableSchema>;

/** Buscar a mano, por nombre o contacto, clientes sin revendedor para pasarlos a una cartera. */
export const buscarClientesLibresSchema = z.object({
  q: z.string().trim().min(2, 'Escribe al menos 2 letras.').max(80),
});
export type BuscarClientesLibresEntrada = z.infer<typeof buscarClientesLibresSchema>;

/** Pasar a la cartera de un revendedor los clientes elegidos a mano. */
export const asignarClientesSchema = z.object({
  clienteIds: z
    .array(uuidSchema)
    .min(1, 'Elige al menos un cliente.')
    .max(50, 'Elige hasta 50 clientes a la vez.')
    .refine((ids) => new Set(ids).size === ids.length, 'Un cliente está repetido.'),
});
export type AsignarClientesEntrada = z.infer<typeof asignarClientesSchema>;

/** Un cliente que coincide con la búsqueda (con o sin revendedor). */
export interface ClienteLibre {
  id: string;
  nombre: string;
  responsable: string | null;
  contacto: string | null;
  /** Servicios vigentes (nombre del servicio), para reconocerlo. */
  servicios: string[];
  /** Revendedor que ya lo tiene en su cartera (null = libre). */
  revendedor?: { id: string; nombre: string } | null;
  /** Suscripciones vigentes que aún no tienen revendedor. */
  sinRevendedor?: number;
}

/** Resultado de traer (o contar) los clientes de un responsable del Gestor. */
export interface ResultadoVincularResponsable {
  aplicado: boolean;
  /** Clientes que pasan (o pasaron) a la cartera del revendedor. */
  clientes: number;
  /** Suscripciones de esos clientes que quedan a su nombre. */
  suscripciones: number;
  /** Clientes con ese responsable que ya son de otro revendedor: no se tocan. */
  deOtroRevendedor: number;
  /**
   * De los clientes que pasan, cuántos coinciden por cada dato (uno puede coincidir
   * por varios). Solo al traer clientes del Gestor.
   */
  porDato?: { responsable: number; whatsapp: number; telegram: number };
}

/** Responsables del Gestor con clientes que aún no están en la cartera de ningún revendedor. */
export interface ResponsableGestor {
  responsable: string;
  clientes: number;
}
