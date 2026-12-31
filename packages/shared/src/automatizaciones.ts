import { z } from 'zod';
import { ALCANCES_CORTE_CREDITO } from './credito-revendedor.js';
import { montoSchema } from './esquemas/dinero.js';
import { PRIORIDADES_TICKET } from './esquemas/soporte.js';

/**
 * Catálogo de automatizaciones (fase 3). Cada tipo tiene una fila en la tabla
 * `automatizaciones` con sus parámetros, que se validan con el esquema de aquí.
 * Las horas son de Venezuela.
 */
export const ZONA_HORARIA = 'America/Caracas';

export const CANALES_AVISO = ['correo', 'whatsapp', 'telegram'] as const;
export type CanalAviso = (typeof CANALES_AVISO)[number];

export const TIPOS_AUTOMATIZACION = [
  'recordatorio_vencimiento',
  'factura_renovacion',
  'aviso_gracia',
  'aviso_suspension',
  'escalado_suspension',
  'aviso_recuperacion',
  'saldo_bajo_revendedor',
  'tasa_automatica',
  'alerta_sla_tickets',
  'alerta_pagos_pendientes',
  'cobro_automatico',
  'stock_bajo_codigos',
  'aviso_datos_acceso',
  'resumen_vencimientos',
  'gestion_automatica',
  'vence_hoy',
  'renovacion_guardada',
  'corte_automatico',
  'aviso_credito_revendedor',
  'corte_credito_revendedor',
  'cobro_por_chat',
] as const;
export type TipoAutomatizacion = (typeof TIPOS_AUTOMATIZACION)[number];

export const FUENTES_TASA = ['bcv', 'json'] as const;
export type FuenteTasa = (typeof FUENTES_TASA)[number];

const hora = z.coerce
  .number({ error: 'Escribe una hora entre 0 y 23.' })
  .int('Escribe una hora entre 0 y 23.')
  .min(0, 'Escribe una hora entre 0 y 23.')
  .max(23, 'Escribe una hora entre 0 y 23.');

/** Entero entre `min` y `max` con el mensaje de error en español. */
const entero = (min: number, max: number, unidad: string) => {
  const m = `Escribe un número entero entre ${min} y ${max} ${unidad}.`;
  return z.coerce.number({ error: m }).int(m).min(min, m).max(max, m);
};

const DIAS_AVISO = 'Escribe días entre 1 y 30, separados por comas.';

const listaSinRepetir = <T extends z.ZodType>(item: T, max: number, nombre: string) =>
  z
    .array(item)
    .min(1, `Indica al menos un valor en ${nombre}.`)
    .max(max, `Como máximo ${max} valores en ${nombre}.`)
    .refine((v) => new Set(v as unknown[]).size === v.length, {
      error: `No repitas valores en ${nombre}.`,
    });

export const PARAMETROS_AUTOMATIZACION = {
  recordatorio_vencimiento: z.object({
    diasAntes: listaSinRepetir(
      z.coerce.number({ error: DIAS_AVISO }).int(DIAS_AVISO).min(1, DIAS_AVISO).max(30, DIAS_AVISO),
      5,
      'los días de aviso',
    ),
    hora,
  }),
  factura_renovacion: z.object({
    diasAntes: entero(1, 15, 'días'),
    hora,
  }),
  aviso_gracia: z.object({}),
  aviso_suspension: z.object({}),
  escalado_suspension: z.object({
    diasSuspendida: entero(1, 30, 'días'),
    prioridad: z.enum(PRIORIDADES_TICKET, { error: 'Elige una prioridad válida.' }),
  }),
  aviso_recuperacion: z.object({}),
  saldo_bajo_revendedor: z.object({ umbralUsd: montoSchema }),
  tasa_automatica: z.object({
    fuente: z.enum(FUENTES_TASA, { error: 'Elige una fuente válida.' }),
    horas: listaSinRepetir(hora, 6, 'las horas'),
    variacionMaximaPct: entero(1, 50, '%'),
  }),
  alerta_sla_tickets: z.object({
    cadaMinutos: entero(15, 1440, 'minutos'),
  }),
  alerta_pagos_pendientes: z.object({
    horasEspera: entero(1, 72, 'horas'),
    hora,
  }),
  cobro_automatico: z.object({
    reintentosDias: listaSinRepetir(entero(1, 10, 'días'), 3, 'los días de reintento'),
    hora,
  }),
  stock_bajo_codigos: z.object({
    umbral: entero(1, 10000, 'códigos'),
    hora,
  }),
  aviso_datos_acceso: z.object({
    /** El WhatsApp del número propio lleva los datos completos, no solo el enlace. */
    conDatos: z.boolean({ error: 'Elige sí o no.' }),
  }),
  resumen_vencimientos: z.object({
    diasAntes: entero(1, 15, 'días'),
    hora,
  }),
  gestion_automatica: z.object({}),
  vence_hoy: z.object({ horas: listaSinRepetir(hora, 3, 'las horas') }),
  renovacion_guardada: z.object({}),
  corte_automatico: z.object({
    hora,
    diasAtras: entero(0, 7, 'días'),
    maxPorNoche: entero(1, 300, 'cortes'),
  }),
  aviso_credito_revendedor: z.object({
    diasAntes: listaSinRepetir(
      z.coerce.number({ error: DIAS_AVISO }).int(DIAS_AVISO).min(1, DIAS_AVISO).max(30, DIAS_AVISO),
      5,
      'los días de aviso',
    ),
    hora,
  }),
  corte_credito_revendedor: z.object({
    hora,
    alcance: z.enum(ALCANCES_CORTE_CREDITO, { error: 'Elige qué cuentas se cortan.' }),
  }),
  cobro_por_chat: z.object({ pausaMinutos: entero(5, 720, 'minutos') }),
} as const satisfies Record<TipoAutomatizacion, z.ZodType>;

export type ParametrosAutomatizacion<T extends TipoAutomatizacion> = z.output<
  (typeof PARAMETROS_AUTOMATIZACION)[T]
>;

export interface DefinicionAutomatizacion<T extends TipoAutomatizacion = TipoAutomatizacion> {
  tipo: T;
  nombre: string;
  descripcion: string;
  /** A quién va dirigida. */
  grupo: 'clientes' | 'revendedores' | 'equipo' | 'finanzas' | 'cuentas';
  /** "programada": corre a sus horas. "evento": la dispara un cambio (p. ej. una suspensión). */
  disparo: 'programada' | 'evento';
  /** Canales que admite. Los avisos al equipo solo van por correo. */
  canales: readonly CanalAviso[];
  /** Canales con los que nace; si falta, solo correo. */
  canalesPorDefecto?: readonly CanalAviso[];
  activaPorDefecto: boolean;
  parametrosPorDefecto: ParametrosAutomatizacion<T>;
}

export const AUTOMATIZACIONES: { [T in TipoAutomatizacion]: DefinicionAutomatizacion<T> } = {
  recordatorio_vencimiento: {
    tipo: 'recordatorio_vencimiento',
    nombre: 'Recordatorio de vencimiento',
    descripcion:
      'Avisa al cliente unos días antes de que venza su suscripción, con el enlace para pagar.',
    grupo: 'clientes',
    disparo: 'programada',
    canales: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: true,
    parametrosPorDefecto: { diasAntes: [7, 3, 1], hora: 9 },
  },
  factura_renovacion: {
    tipo: 'factura_renovacion',
    nombre: 'Factura de renovación',
    descripcion:
      'Emite la factura de renovación unos días antes del vencimiento y envía las instrucciones de pago.',
    grupo: 'clientes',
    disparo: 'programada',
    canales: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: true,
    parametrosPorDefecto: { diasAntes: 3, hora: 8 },
  },
  aviso_gracia: {
    tipo: 'aviso_gracia',
    nombre: 'Aviso de periodo de gracia',
    descripcion: 'Avisa al cliente cuando su suscripción vence sin pago y entra en gracia.',
    grupo: 'clientes',
    disparo: 'evento',
    canales: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: true,
    parametrosPorDefecto: {},
  },
  aviso_suspension: {
    tipo: 'aviso_suspension',
    nombre: 'Aviso de suspensión',
    descripcion: 'Avisa al cliente cuando se agota la gracia y el servicio queda suspendido.',
    grupo: 'clientes',
    disparo: 'evento',
    canales: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: true,
    parametrosPorDefecto: {},
  },
  escalado_suspension: {
    tipo: 'escalado_suspension',
    nombre: 'Escalado a soporte',
    descripcion:
      'Abre un ticket para el equipo cuando una suscripción lleva varios días suspendida sin pago.',
    grupo: 'equipo',
    disparo: 'programada',
    canales: ['correo'],
    activaPorDefecto: true,
    parametrosPorDefecto: { diasSuspendida: 3, prioridad: 'alta' },
  },
  aviso_recuperacion: {
    tipo: 'aviso_recuperacion',
    nombre: 'Aviso de reactivación',
    descripcion: 'Confirma al cliente que su servicio volvió a estar activo tras pagar.',
    grupo: 'clientes',
    disparo: 'evento',
    canales: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: true,
    parametrosPorDefecto: {},
  },
  saldo_bajo_revendedor: {
    tipo: 'saldo_bajo_revendedor',
    nombre: 'Saldo bajo del revendedor',
    descripcion: 'Avisa al revendedor cuando su saldo queda por debajo del umbral.',
    grupo: 'revendedores',
    disparo: 'evento',
    canales: ['correo'],
    activaPorDefecto: true,
    parametrosPorDefecto: { umbralUsd: '5.00' },
  },
  tasa_automatica: {
    tipo: 'tasa_automatica',
    nombre: 'Tasa del bolívar automática',
    descripcion:
      'Consulta la tasa oficial y la registra sola. Si cambia más de lo permitido, no la aplica y avisa a administración.',
    grupo: 'finanzas',
    disparo: 'programada',
    canales: ['correo'],
    activaPorDefecto: false,
    parametrosPorDefecto: { fuente: 'bcv', horas: [9, 13], variacionMaximaPct: 10 },
  },
  alerta_sla_tickets: {
    tipo: 'alerta_sla_tickets',
    nombre: 'Tickets fuera de plazo',
    descripcion: 'Avisa al equipo de soporte de los tickets que pasaron su plazo de respuesta.',
    grupo: 'equipo',
    disparo: 'programada',
    canales: ['correo'],
    activaPorDefecto: true,
    parametrosPorDefecto: { cadaMinutos: 60 },
  },
  alerta_pagos_pendientes: {
    tipo: 'alerta_pagos_pendientes',
    nombre: 'Pagos por conciliar',
    descripcion:
      'Resumen diario al equipo de cobros con los pagos y recargas que llevan horas esperando revisión.',
    grupo: 'equipo',
    disparo: 'programada',
    canales: ['correo'],
    activaPorDefecto: true,
    parametrosPorDefecto: { horasEspera: 12, hora: 10 },
  },
  cobro_automatico: {
    tipo: 'cobro_automatico',
    nombre: 'Cobro automático autorizado',
    descripcion:
      'El día del vencimiento cobra la renovación con el método que el cliente autorizó; si falla, reintenta y le avisa. Nunca cobra sin autorización.',
    grupo: 'clientes',
    disparo: 'programada',
    canales: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: true,
    parametrosPorDefecto: { reintentosDias: [1, 3, 5], hora: 7 },
  },
  stock_bajo_codigos: {
    tipo: 'stock_bajo_codigos',
    nombre: 'Pocos códigos en inventario',
    descripcion:
      'Resumen diario a administración con los planes que entregan códigos y tienen pocos disponibles (o entregas esperando stock).',
    grupo: 'equipo',
    disparo: 'programada',
    canales: ['correo'],
    activaPorDefecto: true,
    parametrosPorDefecto: { umbral: 10, hora: 9 },
  },
  aviso_datos_acceso: {
    tipo: 'aviso_datos_acceso',
    nombre: 'Aviso de datos de acceso nuevos',
    descripcion:
      'Avisa a los clientes de una cuenta cuando cambia su correo, su clave o el PIN de su perfil, para que vean los datos nuevos en «Mis accesos». El correo nunca lleva la clave ni el PIN; el WhatsApp de tu número y el Telegram pueden llevarlos si lo enciendes. A los clientes de un revendedor les avisa el revendedor.',
    grupo: 'clientes',
    disparo: 'evento',
    canales: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: true,
    parametrosPorDefecto: { conDatos: false },
  },
  resumen_vencimientos: {
    tipo: 'resumen_vencimientos',
    nombre: 'Resumen de vencimientos',
    descripcion:
      'Un correo al día a cada cliente y revendedor con cuántas suscripciones le vencen pronto (o ya vencieron y están en gracia), con la lista y el enlace a «Mis accesos» o «Accesos de clientes». Si no tiene ninguna, no se envía.',
    grupo: 'revendedores',
    disparo: 'programada',
    canales: ['correo'],
    activaPorDefecto: true,
    parametrosPorDefecto: { diasAntes: 3, hora: 8 },
  },
  gestion_automatica: {
    tipo: 'gestion_automatica',
    nombre: 'Gestión automática',
    descripcion:
      'NV ACCESS, en tu PC, revisa y cambia tus cuentas: vencimiento, contraseña, dispositivos, perfiles y PIN. Apagada, NV ACCESS no recibe tareas ni puede pedir nuevas; la llave de la PC sigue guardada.',
    grupo: 'cuentas',
    disparo: 'evento',
    canales: [],
    activaPorDefecto: true,
    parametrosPorDefecto: {},
  },
  vence_hoy: {
    tipo: 'vence_hoy',
    nombre: 'Vence hoy',
    descripcion:
      'El mismo día del vencimiento le escribe al cliente a las horas que elijas (la última, como último aviso). Si tiene varios servicios, van juntos en un solo mensaje. No le escribe a quien ya mandó su pago.',
    grupo: 'clientes',
    disparo: 'programada',
    canales: ['correo', 'whatsapp', 'telegram'],
    canalesPorDefecto: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: false,
    parametrosPorDefecto: { horas: [9, 20] },
  },
  renovacion_guardada: {
    tipo: 'renovacion_guardada',
    nombre: 'Renovación guardada',
    descripcion:
      'Cuando se confirma el pago de una renovación, la fecha nueva se guarda sola y al cliente le llega la confirmación con esa fecha.',
    grupo: 'clientes',
    disparo: 'evento',
    canales: ['correo', 'whatsapp', 'telegram'],
    canalesPorDefecto: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: false,
    parametrosPorDefecto: {},
  },
  corte_automatico: {
    tipo: 'corte_automatico',
    nombre: 'Liberar perfiles sin renovar',
    descripcion:
      'A la hora elegida del día en que vence, libera el perfil de quien no renovó y suspende su servicio. No toca a quien tiene un pago en revisión ni a los clientes con una nota «No cortar». Si hay más cortes que el tope, no corta a nadie y avisa al equipo. Al terminar, el equipo recibe la lista con las claves o PIN que faltan por cambiar.',
    grupo: 'cuentas',
    disparo: 'programada',
    canales: ['correo'],
    activaPorDefecto: false,
    parametrosPorDefecto: { hora: 22, diasAtras: 2, maxPorNoche: 50 },
  },
  aviso_credito_revendedor: {
    tipo: 'aviso_credito_revendedor',
    nombre: 'Aviso del crédito por vencer',
    descripcion:
      'Le recuerda al revendedor cuánto debe, hasta qué día y hora puede pagar y qué cuentas se cortan si no paga. Sale los días que elijas y siempre el mismo día del vencimiento.',
    grupo: 'cuentas',
    disparo: 'programada',
    canales: ['correo', 'whatsapp', 'telegram'],
    canalesPorDefecto: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: true,
    parametrosPorDefecto: { diasAntes: [7, 3, 1], hora: 9 },
  },
  corte_credito_revendedor: {
    tipo: 'corte_credito_revendedor',
    nombre: 'Línea de crédito de revendedores',
    descripcion:
      'Encendida, los revendedores de los niveles con crédito pueden comprar sin saldo, después de aceptar las condiciones. Si no pagan a tiempo, a la hora elegida se cortan sus cuentas y se bloquea su crédito. Lo que ya aceptaron no cambia: la hora y el alcance nuevos valen para los próximos créditos. Apagada, nadie puede usar crédito y no se corta a nadie.',
    grupo: 'cuentas',
    disparo: 'programada',
    canales: ['correo', 'whatsapp', 'telegram'],
    canalesPorDefecto: ['correo', 'whatsapp', 'telegram'],
    activaPorDefecto: false,
    parametrosPorDefecto: { hora: 22, alcance: 'credito' },
  },
  cobro_por_chat: {
    tipo: 'cobro_por_chat',
    nombre: 'Cobro por chat',
    descripcion:
      'Si un cliente escribe por WhatsApp o Telegram que quiere pagar o renovar, le pregunta con qué método y luego le da el monto en la moneda de ese método, con los datos para pagar. Si dice que paga en bolívares, el monto va en bolívares. También sirve para la deuda de crédito de un revendedor. No confirma pagos: el comprobante lo revisa el equipo. Si alguien del equipo está respondiendo ese chat, no se mete.',
    grupo: 'clientes',
    disparo: 'evento',
    canales: ['whatsapp', 'telegram'],
    canalesPorDefecto: ['whatsapp', 'telegram'],
    activaPorDefecto: false,
    parametrosPorDefecto: { pausaMinutos: 30 },
  },
};

/** Cambios que administración hace a una automatización. */
export const actualizarAutomatizacionSchema = z.object({
  activa: z.boolean().optional(),
  canales: z
    .array(z.enum(CANALES_AVISO))
    .min(1, 'Elige al menos un canal.')
    .refine((v) => new Set(v).size === v.length, { error: 'No repitas canales.' })
    .optional(),
  /** Se valida con el esquema del tipo en la API. */
  parametros: z.record(z.string(), z.unknown()).optional(),
});
export type ActualizarAutomatizacionEntrada = z.output<typeof actualizarAutomatizacionSchema>;

export const ESTADOS_NOTIFICACION = ['pendiente', 'enviada', 'fallida', 'omitida'] as const;
export type EstadoNotificacion = (typeof ESTADOS_NOTIFICACION)[number];

export const filtroNotificacionesSchema = z.object({
  canal: z.enum(CANALES_AVISO).optional(),
  estado: z.enum(ESTADOS_NOTIFICACION).optional(),
  automatizacion: z.enum(TIPOS_AUTOMATIZACION).optional(),
  clienteId: z.uuid().optional(),
  pagina: z.coerce.number().int().min(1).max(1000).default(1),
});

/** Mensaje de prueba para comprobar un canal desde el panel. */
export const avisoPruebaSchema = z.object({
  canal: z.enum(CANALES_AVISO),
  /** Correo, teléfono en formato internacional (+58...) o @usuario de Telegram. */
  destino: z.string().trim().min(5).max(254),
});

/** Consulta de prueba de la tasa automática (sin guardar). Sin fuente usa la configurada. */
export const probarTasaSchema = z.object({
  fuente: z.enum(FUENTES_TASA).optional(),
});

export const preferenciasAvisosSchema = z.object({
  recibirRecordatorios: z.boolean(),
});
