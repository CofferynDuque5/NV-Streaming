/**
 * Línea de crédito de los revendedores: monto según el nivel, un mes como máximo y corte de
 * sus cuentas a la hora fijada si no paga. Las condiciones que acepta quedan guardadas con
 * su crédito y no cambian aunque después cambie la configuración.
 */
import { z } from 'zod';
import { formatearMonto } from './monedas.js';
import type { Decimal } from './tipos-negocio.js';
import { horaTexto } from './horas.js';

export const ESTADOS_CREDITO = ['abierto', 'cortado', 'pagado'] as const;
export type EstadoCredito = (typeof ESTADOS_CREDITO)[number];
/** Qué se corta si no se paga: solo lo comprado a crédito o todo lo que vendió con NV. */
export const ALCANCES_CORTE_CREDITO = ['credito', 'todas'] as const;
export type AlcanceCorteCredito = (typeof ALCANCES_CORTE_CREDITO)[number];

/** Plazo máximo para pagar, contado desde la primera compra a crédito. */
export const MAX_DIAS_CREDITO = 30;
/** Súbela si cambia el texto de `terminosCredito`: obliga a leerlo y aceptarlo de nuevo. */
export const VERSION_TERMINOS_CREDITO = '1.0';

export interface CondicionesCredito {
  limiteUsd: Decimal;
  dias: number;
  /** Hora de Venezuela (0 a 23) en que vence el plazo y se cortan las cuentas. */
  hora: number;
  alcance: AlcanceCorteCredito;
}

/** Lo que el revendedor lee y acepta antes de usar su crédito. */
export function terminosCredito(c: CondicionesCredito): string[] {
  const hora = horaTexto(c.hora);
  return [
    `Puedes comprar hasta ${formatearMonto(c.limiteUsd, 'USD')} sin tener saldo. El monto depende de tu nivel.`,
    `Tienes ${c.dias} ${c.dias === 1 ? 'día' : 'días'} para pagar todo lo que uses. El plazo empieza con tu primera compra a crédito y termina a las ${hora} (hora de Venezuela) del último día. Lo que compres después vence en esa misma fecha.`,
    c.alcance === 'todas'
      ? `Si a esa hora no has pagado, se cortan de inmediato TODAS las cuentas de tus clientes que manejas con NV, incluidas las que pagaste con saldo.`
      : `Si a esa hora no has pagado, se cortan de inmediato todas las cuentas que compraste o renovaste con crédito, aunque tu cliente ya te haya pagado a ti.`,
    'También se bloquea tu crédito. Al pagar la deuda completa se reactivan los servicios que sigan vigentes, quizá con otro perfil. Volver a tener crédito lo decide el equipo.',
    'Pagas recargando saldo: cada recarga confirmada paga tu crédito. Si la mandaste para renovar servicios y el plazo sigue abierto, primero los renueva y lo que sobre paga el crédito. Si reportaste tu pago antes de la hora límite, no se corta nada mientras el equipo lo revisa. Si lo rechaza, se corta enseguida.',
    'Aceptas que te escribamos a tu correo y a tu WhatsApp sobre este crédito.',
  ];
}

export const SITUACIONES_CREDITO = [
  /** Su nivel no tiene crédito, o la línea está apagada. */
  'no_ofrecida',
  'bloqueada',
  'por_aceptar',
  'abierta',
  /** Pasó la hora y no ha pagado (se cortaron sus cuentas o está por cortarse). */
  'vencida',
] as const;
export type SituacionCredito = (typeof SITUACIONES_CREDITO)[number];

export interface CreditoRevendedorPublico extends CondicionesCredito {
  situacion: SituacionCredito;
  motivoBloqueo: string | null;
  /** Lo que debe ahora. */
  deudaUsd: Decimal;
  /** Lo que todavía puede usar (0 si no lo ha aceptado). */
  disponibleUsd: Decimal;
  /** Fecha y hora límite; null si todavía no lo usa. */
  venceEn: string | null;
  /** Cuándo vencería si lo usara por primera vez hoy. */
  venceSiUsaHoy: string;
  aceptadoEn: string | null;
  cuentasCortadas: number;
  terminosVersion: string;
}

export const aceptarCreditoSchema = z.object({
  acepto: z.literal(true, { error: 'Marca que entiendes y aceptas las condiciones.' }),
  /** Lo que se le mostró: si cambió mientras leía, se le pide leerlo de nuevo. */
  limiteUsd: z.string().max(20),
  dias: z.number().int(),
  hora: z.number().int(),
  alcance: z.enum(ALCANCES_CORTE_CREDITO),
  terminosVersion: z.string().max(20),
});
export type AceptarCreditoEntrada = z.infer<typeof aceptarCreditoSchema>;

export const bloqueoCreditoSchema = z
  .object({
    bloqueado: z.boolean({ error: 'Elige si se bloquea o no.' }),
    motivo: z.string().trim().max(300, 'El motivo es demasiado largo.').optional(),
  })
  .refine((v) => !v.bloqueado || (v.motivo?.length ?? 0) >= 3, {
    path: ['motivo'],
    error: 'Escribe el motivo: lo verá el revendedor.',
  });
export type BloqueoCreditoEntrada = z.infer<typeof bloqueoCreditoSchema>;
