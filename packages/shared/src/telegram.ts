import { z } from 'zod';
import { type TipoAutomatizacion, TIPOS_AUTOMATIZACION } from './automatizaciones.js';

/** Telegram: el bot de la empresa y los chats vinculados a clientes y revendedores. */

/** Telegram corta los mensajes de texto en 4096 caracteres. */
export const TELEGRAM_MAX_TEXTO = 4096;

export const conectarTelegramSchema = z.object({
  /** Lo entrega @BotFather al crear el bot. */
  token: z
    .string()
    .trim()
    .regex(
      /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/,
      'Pega el token completo de @BotFather, por ejemplo 123456789:AAE…',
    ),
});
export type ConectarTelegramEntrada = z.output<typeof conectarTelegramSchema>;

export const ajustesTelegramSchema = z.object({
  activo: z.boolean(),
  /** Avisos que salen por Telegram (además o en vez de los otros canales). */
  avisos: z.array(z.enum(TIPOS_AUTOMATIZACION)).max(TIPOS_AUTOMATIZACION.length),
});
export type AjustesTelegramEntrada = z.output<typeof ajustesTelegramSchema>;

export interface PanelTelegram {
  /** Nulo si no hay bot conectado. El token nunca se devuelve. */
  bot: { usuario: string; nombre: string; enlace: string; conectadoEn: string } | null;
  /** Está recibiendo mensajes ahora mismo. */
  escuchando: boolean;
  /** Por qué no puede recibir mensajes, si es el caso. */
  error: string | null;
  activo: boolean;
  avisos: { tipo: TipoAutomatizacion; nombre: string; activa: boolean; telegram: boolean }[];
  vinculados: { clientes: number; clientesActivos: number; revendedores: number };
}

/** Telegram de un cliente o revendedor, visto por esa persona o por el equipo. */
export interface EstadoVinculoTelegram {
  /** Hay un bot conectado con el que vincularse. */
  disponible: boolean;
  /** Los avisos por Telegram están encendidos. */
  avisosActivos: boolean;
  vinculo: {
    usuario: string | null;
    nombre: string | null;
    bloqueado: boolean;
    desde: string;
  } | null;
}

export interface EnlaceVinculoTelegram {
  /** https://t.me/<bot>?start=<token>: de un solo uso. */
  url: string;
  caducaEn: string;
}

/** Enlace que abre el bot; con `token`, además vincula el chat. */
export const enlaceBotTelegram = (bot: string, token?: string): string =>
  `https://t.me/${bot}${token ? `?start=${token}` : ''}`;
