import { z } from 'zod';
import { type TipoAutomatizacion, TIPOS_AUTOMATIZACION } from './automatizaciones.js';

/**
 * Avisos automáticos por el número propio, vinculado con código QR. WhatsApp no
 * ofrece esto oficialmente y bloquea los números que escriben de golpe: por eso
 * salen de uno en uno, con pausas al azar, dentro de un horario y con topes.
 */

const minuto = (max: number) => {
  const m = 'Elige una hora válida.';
  return z.coerce.number({ error: m }).int(m).min(0, m).max(max, m);
};
const entero = (min: number, max: number, que: string) => {
  const m = `Escribe ${que} entre ${min} y ${max}.`;
  return z.coerce.number({ error: m }).int(m).min(min, m).max(max, m);
};

/** Topes que el panel no deja pasar, por muy confiado que se esté. */
export const LIMITES_WHATSAPP_QR = {
  pausaSegundos: { min: 5, max: 600 },
  porHora: { min: 1, max: 60 },
  porDia: { min: 1, max: 500 },
} as const;

export const ajustesWhatsAppSchema = z
  .object({
    activo: z.boolean(),
    /** Minutos desde la medianoche (hora de Venezuela). */
    desdeMinuto: minuto(1439),
    hastaMinuto: minuto(1440),
    pausaMinSegundos: entero(5, 600, 'segundos'),
    pausaMaxSegundos: entero(5, 600, 'segundos'),
    maxPorHora: entero(1, 60, 'mensajes por hora'),
    maxPorDia: entero(1, 500, 'mensajes por día'),
    /** Avisos que salen por WhatsApp (además o en vez del correo). */
    avisos: z.array(z.enum(TIPOS_AUTOMATIZACION)).max(TIPOS_AUTOMATIZACION.length).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.hastaMinuto <= v.desdeMinuto) {
      ctx.addIssue({
        code: 'custom',
        path: ['hastaMinuto'],
        message: 'La hora final debe ser posterior a la inicial.',
      });
    }
    if (v.pausaMaxSegundos < v.pausaMinSegundos) {
      ctx.addIssue({
        code: 'custom',
        path: ['pausaMaxSegundos'],
        message: 'La pausa máxima no puede ser menor que la mínima.',
      });
    }
    if (v.maxPorDia < v.maxPorHora) {
      ctx.addIssue({
        code: 'custom',
        path: ['maxPorDia'],
        message: 'El tope del día no puede ser menor que el de una hora.',
      });
    }
  });
export type AjustesWhatsAppEntrada = z.output<typeof ajustesWhatsAppSchema>;

export interface PanelAvisosWhatsApp {
  ajustes: Omit<AjustesWhatsAppEntrada, 'avisos'>;
  /** Avisos a clientes que pueden salir por WhatsApp. */
  avisos: { tipo: TipoAutomatizacion; nombre: string; activa: boolean; whatsapp: boolean }[];
  numero: { conectado: boolean; telefono: string | null };
  cola: { pendientes: number; enviadosHoy: number; enviadosHora: number; fallidosHoy: number };
  /** Clientes activos con WhatsApp, y cuántos no tienen anotado su permiso (no se les escribe). */
  clientes: { conWhatsApp: number; sinPermiso: number };
  actualizadoEn: string | null;
  actualizadoPor: string | null;
}

/** ¿`minutoDia` cae dentro del horario de envío? El minuto final ya no entra. */
export const dentroDeHorario = (
  minutoDia: number,
  a: Pick<AjustesWhatsAppEntrada, 'desdeMinuto' | 'hastaMinuto'>,
): boolean => minutoDia >= a.desdeMinuto && minutoDia < a.hastaMinuto;

/** 22 → "10 p. m.", 0 → "12 a. m.", 12 → "12 m.". */
export const horaTexto = (h: number): string =>
  h === 12 ? '12 m.' : `${h % 12 || 12} ${h < 12 ? 'a. m.' : 'p. m.'}`;
