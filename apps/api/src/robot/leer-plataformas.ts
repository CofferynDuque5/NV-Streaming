import type {
  ComparacionPerfil,
  PerfilWeb,
  PlataformaRobot,
  SituacionPlataforma,
} from '@nv/shared';
import { codigoDe, normalizar } from '../codigos/extraer.js';
import { fechaDe } from '../codigos/fechas-correo.js';

/**
 * Lee lo que muestran Disney+ y Prime Video en la página de la cuenta (plan, próximo
 * cobro, pago fallido, pausa o cancelación), compara los perfiles de la web de la
 * plataforma con los del panel y reconoce los correos con el código para entrar.
 * Funciones puras: no tocan la red ni la base.
 */

export interface LecturaCuenta {
  situacion: SituacionPlataforma;
  plan: string | null;
  vencimiento: string | null;
}

const CLAVE_FECHA =
  /proxim[oa] (factura|pago|cobro|cargo|facturacion|renovacion|fecha de (facturacion|cobro|pago))|fecha de (la )?(proxima )?(facturacion|renovacion|cobro)|se renovar|se renueva|renovacion|renews?|renewal|next (bill|billing|payment|charge)|billing date|vence|vencimiento|finaliza|finalizara|termina|terminara|caduca|expira|ends? on|will end|expires?|hasta el|until|valid through|vigente hasta/;

const PAGO_FALLIDO =
  /pago fallido|fallo (el|tu) pago|no (pudimos|se pudo) (procesar|cobrar|completar)|problema con (tu|el) (pago|metodo de pago|forma de pago)|actualiza (tu|el) (metodo|forma|medio) de pago|payment (failed|issue|problem|declined|was declined)|failed payment|couldn.?t (process|charge|complete)|problem with your payment|update your payment|pago rechazado|tarjeta rechazada|card (was )?declined|pago pendiente|payment (is )?past due|vencido el pago/;
const PAUSA =
  /en pausa|pausad[oa]|esta pausad|paused|is on pause|suspendid[oa]|suspended|on hold|en espera/;
const CAIDA_DISNEY =
  /no tienes (una )?suscripcion|sin suscripcion|suscripcion (cancelada|vencida|expirada|finalizada|inactiva)|reinicia(r)? (tu )?suscripcion|restart (your )?subscription|subscription (has )?(ended|expired|canceled|cancelled)|no active subscription|suscribete ahora|subscribe now/;
const CAIDA_PRIME =
  /no eres miembro|no tienes (una )?membresia|membresia (cancelada|vencida|finalizada|inactiva)|unete a prime|hazte prime|join prime|start your (free )?trial|comienza tu (periodo de )?prueba|prueba gratis de 30|not a (prime )?member|membership (has )?(ended|expired|canceled|cancelled)|no active (subscription|membership)/;
const ACTIVA_DISNEY = /disney\s*\+|disney plus|combo\s*\+|suscripcion|subscription|plan/;
const ACTIVA_PRIME =
  /prime video|membresia (de )?prime|prime membership|amazon prime|miembro prime|prime member/;

function planDisney(texto: string): string | null {
  const t = texto.normalize('NFD').replace(/\p{M}/gu, '');
  const m =
    /(combo\s*\+[^\n]{0,30}|disney\s*\+?\s*(?:premium|estandar|standard|basico|basic|con anuncios|with ads|sin anuncios)(?:\s*\((?:mensual|anual|monthly|annual|yearly)\))?)/i.exec(
      t,
    );
  return m ? m[1]!.replace(/\s+/g, ' ').trim().slice(0, 80) : null;
}

function planPrime(texto: string): string | null {
  const t = texto.normalize('NFD').replace(/\p{M}/gu, '');
  const m =
    /((?:membresia|suscripcion|membership|subscription)\s+(?:de\s+)?(?:amazon\s+)?prime(?:\s+video)?(?:\s+(?:mensual|anual|monthly|annual))?|prime video(?:\s+(?:con anuncios|sin anuncios|ad-?free|with ads))?|amazon prime(?:\s+(?:mensual|anual|monthly|annual))?)/i.exec(
      t,
    );
  return m ? m[1]!.replace(/\s+/g, ' ').trim().slice(0, 80) : null;
}

/** Primera fecha de una línea con «próxima factura», «se renueva», «vence»… (o la siguiente). */
export function vencimientoDe(texto: string): string | null {
  const t = normalizar(texto);
  const espanol = /\b(tu|cuenta|plan|factura|proxim|pago|suscripcion|membresia|perfiles)\b/.test(t);
  const lineas = texto
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = 0; i < lineas.length; i++) {
    if (!CLAVE_FECHA.test(normalizar(lineas[i]!))) continue;
    const f =
      fechaDe(lineas[i]!, espanol) ?? fechaDe(`${lineas[i]} ${lineas[i + 1] ?? ''}`, espanol);
    if (f) return f;
  }
  return null;
}

export function leerCuenta(plataforma: PlataformaRobot, texto: string): LecturaCuenta {
  const t = normalizar(texto);
  const plan = plataforma === 'disney' ? planDisney(texto) : planPrime(texto);
  const vencimiento = vencimientoDe(texto);
  let situacion: SituacionPlataforma = 'desconocida';
  if (PAGO_FALLIDO.test(t)) situacion = 'pago_fallido';
  else if (PAUSA.test(t)) situacion = 'pausa';
  else if ((plataforma === 'disney' ? CAIDA_DISNEY : CAIDA_PRIME).test(t)) situacion = 'caida';
  else if (plan || vencimiento || (plataforma === 'disney' ? ACTIVA_DISNEY : ACTIVA_PRIME).test(t))
    situacion = 'al_dia';
  return { situacion, plan, vencimiento };
}

/** ¿La lectura permite poner la fecha en la cuenta? Solo si está al día y hay fecha. */
export function fechaAplicable(l: LecturaCuenta): l is LecturaCuenta & { vencimiento: string } {
  return l.situacion === 'al_dia' && l.vencimiento !== null;
}

/** Nombre para comparar: sin tildes, mayúsculas ni espacios de más. */
export const nombreComparable = (s: string) =>
  normalizar(s)
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Nombre que debe tener el perfil en la plataforma: el del cliente que lo usa o, si está
 * libre, «Perfil N» con su número en el panel.
 */
export function nombreEnPlataforma(p: { numero: number; cliente?: string | null }): string {
  const c = p.cliente?.replace(/\s+/g, ' ').trim();
  return c ? c : `Perfil ${p.numero}`;
}

/** ¿El nombre de la web es el esperado? Vale el nombre completo o solo sus primeras palabras. */
export function mismoNombre(esperado: string, web: string): boolean {
  const e = nombreComparable(esperado);
  const w = nombreComparable(web);
  if (!w) return false;
  if (e === w) return true;
  return !/^perfil \d+$/.test(e) && `${e} `.startsWith(`${w} `);
}

/**
 * Compara los perfiles del panel con los de la web POR NOMBRE, no por posición: en la
 * plataforma, salvo el primero, los perfiles no siempre salen en el mismo orden. Si el
 * panel trae `nombreWeb` (el cliente asignado o «Perfil N»), ese es el nombre que debe
 * tener en la web. Primero se emparejan los nombres exactos y después los que coinciden
 * por las primeras palabras. Las filas van en el orden de la web; al final, los que faltan.
 */
export function compararPerfiles(
  panel: {
    perfilId: string;
    numero: number;
    nombre: string;
    nombreWeb?: string;
    conPin: boolean;
  }[],
  web: PerfilWeb[],
): ComparacionPerfil[] {
  const ordenados = [...panel]
    .sort((a, b) => a.numero - b.numero)
    .map((o) => ({
      perfilId: o.perfilId,
      numero: o.numero,
      nombre: o.nombreWeb ?? o.nombre,
      conPin: o.conPin,
    }));
  const usados = new Set<string>();
  const par: ((typeof ordenados)[number] | null)[] = web.map((w) => {
    const p = ordenados.find(
      (x) => !usados.has(x.perfilId) && nombreComparable(x.nombre) === nombreComparable(w.nombre),
    );
    if (p) usados.add(p.perfilId);
    return p ?? null;
  });
  web.forEach((w, i) => {
    if (par[i]) return;
    const p = ordenados.find((x) => !usados.has(x.perfilId) && mismoNombre(x.nombre, w.nombre));
    if (p) {
      usados.add(p.perfilId);
      par[i] = p;
    }
  });
  const r: ComparacionPerfil[] = web.map((w, i) => {
    const p = par[i] ?? null;
    const resultado: ComparacionPerfil['resultado'] = !p
      ? 'sobra_en_web'
      : w.conPin !== null && w.conPin !== p.conPin
        ? 'pin_distinto'
        : 'igual';
    return { posicion: i + 1, panel: p, web: w, resultado };
  });
  for (const p of ordenados) {
    if (!usados.has(p.perfilId))
      r.push({ posicion: r.length + 1, panel: p, web: null, resultado: 'falta_en_web' });
  }
  return r;
}

/** ¿Es el correo de la plataforma con el código para entrar o confirmar un cambio? */
export function esCorreoCodigo(plataforma: PlataformaRobot, de: string, asunto: string): boolean {
  const d = normalizar(de);
  const a = normalizar(asunto);
  if (plataforma === 'disney') {
    if (!/disney|mydisney/.test(d)) return false;
    return /codigo|code|passcode|acceso unico|one-?time|verific/.test(a);
  }
  const remitente = REMITENTES[plataforma];
  if (!remitente.test(d)) return false;
  return /verific|verify|codigo|code|otp|inicio de sesion|iniciar sesion|sign-?in|intento|contrasena unica|one time password|acceso temporal|passcode/.test(
    a,
  );
}

/** Quién manda los correos de cada plataforma (para no tomar un código ajeno). */
const REMITENTES: Record<Exclude<PlataformaRobot, 'disney'>, RegExp> = {
  prime: /amazon|primevideo|prime video/,
  netflix: /netflix/,
  max: /hbo|max\.com|hbomax/,
  paramount: /paramount/,
  crunchyroll: /crunchyroll/,
  vix: /vix/,
  youtube: /youtube|google/,
  apple: /apple|itunes/,
  spotify: /spotify/,
  chatgpt: /openai|chatgpt/,
};

/** Código de 6 dígitos del correo (Disney y Amazon lo mandan solo en su línea; OpenAI, al final del asunto). */
export function codigoDelCorreo(asunto: string, texto: string): string | null {
  const c = codigoDe(asunto, texto);
  if (c && /^\d{6}$/.test(c)) return c;
  // OpenAI lo pone al final del asunto: «Tu código de ChatGPT es 482913».
  const alFinal = /(?:c[oó]digo|code)\b.*?\b(\d{6})\s*$/i.exec(asunto)?.[1];
  if (alFinal) return alFinal;
  const solo = texto
    .split(/\n/)
    .map((l) => l.replace(/\s/g, ''))
    .find((l) => /^\d{6}$/.test(l));
  return solo ?? null;
}

const PALABRAS_CLAVE = [
  'Faster',
  'Rocket',
  'Planeta',
  'Cometa',
  'Halcon',
  'Jaguar',
  'Trueno',
  'Volcan',
  'Galaxia',
  'Bosque',
  'Sonido',
  'Estrella',
  'Cobalto',
  'Pirata',
  'Delfin',
  'Condor',
  'Tornado',
  'Ritmo',
];

/**
 * Clave para el corte de Spotify, como la pide Nathan: una palabra, 5 números y @ o $
 * (p. ej. «Faster20932@»). Cumple lo de Spotify: 10+ caracteres, una letra y un número o símbolo.
 */
export function claveCorte(azar: (n: number) => number): string {
  const palabra = PALABRAS_CLAVE[azar(PALABRAS_CLAVE.length)]!;
  const numeros = String(10_000 + azar(90_000));
  return `${palabra}${numeros}${azar(2) ? '@' : '$'}`;
}

/** Clave segura para cambiar la de la plataforma: letras, números y un símbolo, sin confusas. */
export function claveNueva(azar: (n: number) => number): string {
  const letras = 'abcdefghjkmnpqrstuvwxyz';
  const mayus = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const nums = '23456789';
  const simb = '#@*!';
  const de = (s: string) => s[azar(s.length)]!;
  const base = [de(mayus), de(letras), de(letras), de(letras), de(nums), de(nums), de(simb)];
  while (base.length < 12) base.push(de(letras + nums + mayus));
  for (let i = base.length - 1; i > 0; i--) {
    const j = azar(i + 1);
    [base[i], base[j]] = [base[j]!, base[i]!];
  }
  // Que empiece con letra (algunas plataformas no aceptan símbolos al inicio).
  const k = base.findIndex((ch) => /[a-zA-Z]/.test(ch));
  if (k > 0) [base[0], base[k]] = [base[k]!, base[0]!];
  return base.join('');
}
