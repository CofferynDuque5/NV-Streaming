/**
 * Cobro por chat: entiende cuándo un cliente pregunta cómo pagar y arma las respuestas.
 * Primero el método, después el monto en la moneda de ese método. Ante la duda no contesta:
 * el mensaje queda sin leer para el equipo.
 */
import { formatearMonto, type Moneda } from './monedas.js';
import type { Decimal } from './tipos-negocio.js';
import { normalizarPalabra } from './lector-pedidos.js';

/** Tipos con que se guardan estas respuestas en la bandeja (para reconocerlas después). */
export const TIPO_BOT_METODOS = 'bot_metodos';
export const TIPO_BOT_MONTO = 'bot_monto';
export const esRespuestaAutomatica = (tipo: string): boolean => tipo.startsWith('bot_');

export interface MetodoChat {
  id: string;
  nombre: string;
  moneda: Moneda;
  instrucciones: string;
}

export type IntencionPago =
  { tipo: 'metodo'; metodoId: string } | { tipo: 'moneda'; moneda: Moneda } | { tipo: 'metodos' };

const EN_PALABRAS: Record<Moneda, string> = {
  VES: 'bolívares',
  USD: 'dólares',
  EUR: 'euros',
  COP: 'pesos colombianos',
  ARS: 'pesos argentinos',
  PEN: 'soles',
};

/** Ya pagó, se queja o no quiere: lo atiende una persona. */
const NO_CONTESTAR =
  /\b(ya (te |les |lo |la )?(pague|page|cancele|hice|transferi|envie|mande|deposite|esta)|pague|cancele|transferi|deposite|capture|captura|comprobante|referencia|reembolso|devolucion|devuelv\w*|me cobraron|de mas|problema|error|reclamo|estafa\w*|no (me )?(funciona|sirve|entra|abre|deja|carga)|no (quiero|voy|deseo|puedo|pienso)|cancelar (el|mi|la) (servicio|suscripcion|cuenta|plan))\b/;
const HABLA_DE_PAGAR =
  /\b(pago|pagos|pagar|pagarte|pagarles|pagare|pagamos|pagando|renovar|renuevo|renovacion|renovo|cuanto|monto|precio|transferir|transferencia|transfiero|deposito|depositar|datos de|metodos?|formas? de)\b/;
const PIDE_PAGAR = [
  /\b(como|donde|a donde|adonde|quiero|quisiera|puedo|voy a|para|deseo|necesito|listo para)\b.{0,25}\b(pagar\w*|pago|renovar\w*|renuevo|transferir|depositar)\b/,
  /\b(metodos?|formas?|medios?|datos|opciones|cuentas?)\b.{0,12}\b(de|para( el)?) (pago|pagos|pagar\w*|renovar)\b/,
  /\bcuanto\b.{0,20}\b(es|debo|seria|sale|cuesta|tengo que|hay que|pago|pagar|queda|cancelar)\b/,
  /^(pagar|renovar|pago|renovacion|quiero renovar)$/,
];
const MONEDAS_ESCRITAS: [Moneda, RegExp][] = [
  ['VES', /\b(bs|bss|bsf|bsd|ves|bolivar|bolivares|bolos|bolivitas|pago ?movil)\b/],
  ['USD', /\b(usd|dolar|dolares|divisas)\b/],
  ['EUR', /\b(eur|euro|euros)\b/],
  ['PEN', /\b(pen|soles|yape|plin)\b/],
];
/** Palabras de un nombre de método que no lo distinguen de los demás. */
const GENERICAS = new Set(
  'pago pagos transferencia transferencias bancaria bancario banco cuenta billetera digital electronica dolares dolar bolivares euros pesos soles movil en de por con efectivo'.split(
    ' ',
  ),
);

/**
 * Qué pide el mensaje, o null si no habla de pagar (o es mejor que lo vea una persona).
 * `lista` son los métodos que se le ofrecieron en la última respuesta, si fue la última.
 */
export function leerIntencionDePago(
  texto: string,
  metodos: MetodoChat[],
  lista: MetodoChat[] | null,
): IntencionPago | null {
  const n = normalizarPalabra(texto).replace(/[.@+]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!n || n.length > 240) return null;
  if (lista) {
    const numero = /^(?:(?:la|el|opcion|numero|con (?:la|el)) )?(\d{1,2})$/.exec(n)?.[1];
    if (numero) {
      const m = lista[Number(numero) - 1];
      return m ? { tipo: 'metodo', metodoId: m.id } : { tipo: 'metodos' };
    }
  }
  if (NO_CONTESTAR.test(n)) return null;
  // Un mensaje largo que solo menciona una moneda o un banco no es una pregunta de pago.
  const palabras = n.split(' ');
  const pagando = lista !== null || palabras.length <= 4 || HABLA_DE_PAGAR.test(n);
  if (pagando) {
    const candidatos = lista ?? metodos;
    const nombrados = candidatos.filter((m) => {
      const nombre = normalizarPalabra(m.nombre);
      return (
        ` ${n} `.includes(` ${nombre} `) ||
        nombre.split(' ').some((p) => p.length >= 4 && !GENERICAS.has(p) && palabras.includes(p))
      );
    });
    if (nombrados.length === 1) return { tipo: 'metodo', metodoId: nombrados[0]!.id };
    const moneda = MONEDAS_ESCRITAS.find(([, re]) => re.test(n))?.[0];
    if (moneda && metodos.some((m) => m.moneda === moneda)) return { tipo: 'moneda', moneda };
  }
  return PIDE_PAGAR.some((re) => re.test(n)) ? { tipo: 'metodos' } : null;
}

const lineaMetodo = (m: MetodoChat, i: number) =>
  `${i + 1}. ${m.nombre} (${EN_PALABRAS[m.moneda]})`;

/** Los métodos que se le ofrecieron, leídos del propio mensaje: no dependen del orden de hoy. */
export function metodosOfrecidos(texto: string, metodos: MetodoChat[]): MetodoChat[] {
  const r: MetodoChat[] = [];
  for (const linea of texto.split('\n')) {
    const m = metodos.find((x) => lineaMetodo(x, r.length) === linea);
    if (m) r.push(m);
  }
  return r;
}

export interface ConceptoPorPagar {
  concepto: string;
  monto: Decimal;
}

const PERSONA = 'Si prefieres hablar con una persona, escríbenos y te atendemos.';

export function mensajeMetodos(
  nombre: string | null,
  conceptos: string[],
  metodos: MetodoChat[],
): string {
  return [
    `Hola${nombre ? ` ${nombre}` : ''} 👋 Esto es lo que tienes por pagar:`,
    ...conceptos.map((c) => `• ${c}`),
    '',
    '¿Cómo vas a pagar? Responde con el número y te doy el monto:',
    ...metodos.map(lineaMetodo),
    '',
    PERSONA,
  ].join('\n');
}

const detalle = (items: ConceptoPorPagar[], moneda: Moneda) =>
  items.length > 1
    ? items.map((i) => `• ${i.concepto}: ${formatearMonto(i.monto, moneda)}`)
    : [items[0]!.concepto];

/** El monto en la moneda del método elegido y los datos para pagar. */
export function mensajeMonto(
  metodo: MetodoChat,
  items: ConceptoPorPagar[],
  total: Decimal,
): string {
  return [
    `*${metodo.nombre}*`,
    `Monto: *${formatearMonto(total, metodo.moneda)}*`,
    ...detalle(items, metodo.moneda),
    '',
    metodo.instrucciones.trim(),
    '',
    metodo.moneda === 'USD'
      ? 'Cuando pagues, manda el comprobante por aquí y el equipo lo confirma.'
      : 'Es el monto de hoy. Cuando pagues, manda el comprobante por aquí y el equipo lo confirma.',
  ].join('\n');
}

/** Dijo la moneda («en bolívares») y hay varios métodos: el monto ya va en esa moneda. */
export function mensajeMontoYMetodos(
  moneda: Moneda,
  items: ConceptoPorPagar[],
  total: Decimal,
  metodos: MetodoChat[],
): string {
  return [
    `En ${EN_PALABRAS[moneda]} son *${formatearMonto(total, moneda)}*.`,
    ...detalle(items, moneda),
    '',
    '¿Con cuál vas a pagar? Responde con el número y te paso los datos:',
    ...metodos.map(lineaMetodo),
    '',
    PERSONA,
  ].join('\n');
}
