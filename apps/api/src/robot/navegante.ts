import type { DiagnosticoRobot } from '@nv/shared';
import type { Locator, Page } from 'playwright-core';
import { normalizar } from '../codigos/extraer.js';
import { tapar } from '../codigos/extraer-proveedor.js';

/**
 * Herramientas del robot de Gestión automática para moverse por una página como
 * una persona (mouse, tecleo con pausas) y pedir ayuda en vivo cuando algo no sale.
 * Nunca escribe en registros el correo, la clave, los códigos ni los PIN.
 */

export type MotivoErrorCuenta =
  | 'CANCELADA'
  | 'SIN_AYUDA'
  | 'NAVEGADOR'
  | 'ENTRADA'
  | 'CLAVE_INCORRECTA'
  | 'LECTURA'
  | 'NO_SE_PUDO';

/** Error con un mensaje que se puede mostrar al equipo (sin datos sensibles). */
export class ErrorCuenta extends Error {
  constructor(
    readonly motivo: MotivoErrorCuenta,
    mensaje: string,
    readonly diagnostico: DiagnosticoRobot | null = null,
  ) {
    super(mensaje);
  }
}

/**
 * Pide ayuda a una persona desde el panel. Vuelve cuando se resolvió (o pulsó «Listo»);
 * lanza ErrorCuenta CANCELADA o SIN_AYUDA si la cancelan o nadie responde a tiempo.
 */
export type PedirAyuda = (
  mensaje: string,
  resuelto?: () => Promise<boolean>,
  /** El paso que el robot no encontró: lo que pulse la persona se aprende para ese paso. */
  aprender?: string,
) => Promise<void>;

/** Pantalla en vivo y lo aprendido (lo pone el robot; en las pruebas puede faltar). */
export interface EnVivo {
  /** Cuenta lo que está haciendo el robot ahora. */
  paso(texto: string): void;
  /** Antes de cada acción: si la persona pidió el control, se lo da y espera. */
  antes(): Promise<void>;
  /** Lo que pulsó una persona otras veces para este paso (lo más usado primero). */
  aprendido(paso: string): string[];
}

/** Expresión que reconoce exactamente ese texto de botón (sin importar mayúsculas). */
export function textoExacto(texto: string): RegExp {
  return new RegExp(`^\\s*${texto.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
}

const azar = (min: number, max: number) => min + Math.random() * (max - min);
/** Multiplica todas las pausas (en las pruebas se acorta). */
let ritmo = 1;
export const ritmoRobot = (r: number) => {
  ritmo = r;
};
export const pausa = (min: number, max: number) =>
  new Promise((r) => setTimeout(r, Math.round(azar(min, max) * ritmo)));

export function sinConsulta(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`;
  } catch {
    return '';
  }
}

export async function visible(l: Locator, ms = 1_500): Promise<boolean> {
  return l
    .first()
    .waitFor({ state: 'visible', timeout: Math.max(50, Math.round(ms)) })
    .then(() => true)
    .catch(() => false);
}

/** Avisos legales de reCAPTCHA que salen al pie de muchos inicios de sesión: no son un reto. */
const AVISO_RECAPTCHA =
  /protegid[oa] por recaptcha|protected by recaptcha|recaptcha.*(google|privacidad|privacy|t[eé]rminos|terms)/i;
const PIDE_CAPTCHA =
  /resuelve (este|el) (acertijo|rompecabezas)|solve (this|the) puzzle|introduce los caracteres|escribe los caracteres|ingresa los caracteres|enter the characters|type the characters|verifica que eres (una persona|humano)|confirm (that )?you.?re (a human|not a robot)|no soy un robot|i.?m not a robot|no eres un robot/i;

/**
 * ¿La página pide de verdad un captcha? Un reCAPTCHA invisible (y su aviso al pie) no
 * cuenta. Cuenta un recuadro de captcha visible y de tamaño real, el campo de letras
 * del captcha de Amazon, o un texto que lo pida.
 */
export async function hayCaptcha(page: Page): Promise<boolean> {
  if (/validatecaptcha|\/captcha/i.test(page.url())) return true;
  const amazon = page.locator(
    '#captchacharacters, #auth-captcha-guess, input[name="cvf_captcha_input"], form[action*="validateCaptcha" i]',
  );
  if (await visible(amazon, 200)) return true;
  const marcos = page.locator(
    'iframe[src*="captcha" i], iframe[title*="captcha" i], iframe[src*="arkoselabs" i], iframe[src*="funcaptcha" i], iframe[src*="challenges.cloudflare" i]',
  );
  const n = await marcos.count().catch(() => 0);
  for (let i = 0; i < n; i++) {
    const m = marcos.nth(i);
    const src = (await m.getAttribute('src').catch(() => null)) ?? '';
    if (/size=invisible/i.test(src)) continue;
    if (await m.evaluate((el) => !!el.closest('.grecaptcha-badge')).catch(() => false)) continue;
    if (!(await m.isVisible().catch(() => false))) continue;
    const caja = await m.boundingBox().catch(() => null);
    if (caja && caja.width >= 250 && caja.height >= 70) return true;
  }
  const t = await page
    .locator('body')
    .innerText({ timeout: 3_000 })
    .catch(() => '');
  const lineas = t.split('\n').filter((l) => !AVISO_RECAPTCHA.test(l));
  return PIDE_CAPTCHA.test(lineas.join('\n'));
}

/** La plataforma dice que la clave está mal (no se insiste: podría bloquear la cuenta). */
const CLAVE_MAL =
  /contrase[nñ]a (es )?incorrecta|contrase[nñ]a no (es )?(v[aá]lida|correcta)|clave incorrecta|incorrect password|password (is )?incorrect|wrong password|your password is incorrect|correo electr[oó]nico o (la )?contrase[nñ]a (son )?incorrect|email or password (is |are )?incorrect|no coincide/i;

export interface OpcionesEntrada {
  /** «Disney+», «Prime Video»: para los mensajes. */
  nombre: string;
  correo: string;
  clave: string;
  campoCorreo: string;
  campoClave: string;
  campoCodigo: string;
  /** Botón para seguir tras escribir el correo, la clave o el código. */
  continuar: RegExp;
  /** ¿Ya entró? */
  dentro: (page: Page) => Promise<boolean>;
  /** Busca el código que mandó la plataforma desde `desde`. null si no llegó. */
  pedirCodigo: (desde: Date) => Promise<string | null>;
  /** Botón que hay que pulsar para que manden el código (p. ej. «Enviar código»). */
  enviarCodigo?: RegExp;
  /** Casilla «Mantener la sesión iniciada». */
  recordar?: string;
  /** Cuánto se espera el correo con el código. */
  esperaCodigoMs?: number;
}

/** Una página del robot, con las herramientas para moverse en ella. */
export class Navegante {
  constructor(
    readonly page: Page,
    readonly ayuda: PedirAyuda,
    readonly vivo?: EnVivo,
  ) {}

  /** IP y país con que sale el navegador (por el proxy), si se pudo saber. */
  salida: { ip: string | null; pais: string | null; por: 'proxy' | 'casa' | 'servidor' } | null =
    null;

  /** «la IP 1.2.3.4 (CO) del proxy», «… de tu internet» o «… del servidor», para los avisos. */
  textoSalida(): string {
    const s = this.salida;
    if (!s) return 'una IP que no se pudo comprobar';
    const ip = `IP ${s.ip ?? '?'}${s.pais ? ` (${s.pais.toUpperCase()})` : ''}`;
    const de = { proxy: 'del proxy', casa: 'de tu internet', servidor: 'del servidor' }[s.por];
    return `la ${ip} ${de}`;
  }

  /** Cuenta en la pantalla en vivo qué hace y, si la persona pidió el control, se lo da. */
  async contar(texto: string) {
    this.vivo?.paso(texto);
    await this.vivo?.antes();
  }

  async ir(url: string) {
    await this.contar(
      `Abriendo ${sinConsulta(url)
        .replace(/^https?:\/\//, '')
        .slice(0, 80)}`,
    );
    await this.page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await this.calmar();
    await pausa(1_200, 2_500);
  }

  async calmar(ms = 8_000) {
    await this.page.waitForLoadState('networkidle', { timeout: ms }).catch(() => undefined);
  }

  async texto(): Promise<string> {
    return this.page
      .locator('main')
      .first()
      .innerText({ timeout: 6_000 })
      .then(async (t) =>
        t.trim()
          ? t
          : this.page
              .locator('body')
              .innerText({ timeout: 6_000 })
              .catch(() => ''),
      )
      .catch(() =>
        this.page
          .locator('body')
          .innerText({ timeout: 6_000 })
          .catch(() => ''),
      );
  }

  async diagnostico(paso: string): Promise<DiagnosticoRobot> {
    const texto = await this.texto();
    return {
      paso,
      url: sinConsulta(this.page.url()),
      textos: texto
        .split(/\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 1)
        .slice(0, 40)
        .map(tapar),
      en: new Date().toISOString(),
    };
  }

  async error(motivo: MotivoErrorCuenta, mensaje: string, paso: string): Promise<ErrorCuenta> {
    return new ErrorCuenta(motivo, mensaje, await this.diagnostico(paso).catch(() => null));
  }

  /** Mueve el mouse hasta el elemento como lo haría una persona y hace clic. */
  async clic(el: Locator) {
    await this.vivo?.antes();
    await el.scrollIntoViewIfNeeded().catch(() => undefined);
    const caja = await el.boundingBox().catch(() => null);
    if (caja) {
      await this.page.mouse.move(
        caja.x + caja.width * azar(0.3, 0.7),
        caja.y + caja.height * azar(0.3, 0.7),
        { steps: Math.round(azar(8, 20)) },
      );
      await pausa(150, 450);
    }
    await el.click({ delay: Math.round(azar(40, 120)) });
  }

  /** Escribe letra por letra con pausas irregulares (borra lo que había). */
  async teclear(el: Locator, texto: string) {
    await this.clic(el);
    await pausa(200, 600);
    await el.fill('').catch(() => undefined);
    for (const letra of texto) {
      await this.page.keyboard.type(letra, { delay: Math.round(azar(60, 170) * ritmo) });
      if (Math.random() < 0.07) await pausa(300, 800);
    }
    // Si alguna letra se perdió, se escribe completo.
    const quedo = await el.inputValue().catch(() => texto);
    if (quedo !== texto) await el.fill(texto).catch(() => undefined);
  }

  /** Botón, enlace, pestaña u opción de menú con ese nombre (el primero visible). */
  async boton(nombre: RegExp, ms = 4_000, dentroDe?: Locator): Promise<Locator | null> {
    const base = dentroDe ?? this.page;
    const l = base
      .getByRole('button', { name: nombre })
      .or(base.getByRole('link', { name: nombre }))
      .or(base.getByRole('menuitem', { name: nombre }))
      .or(base.getByRole('tab', { name: nombre }));
    if (await visible(l, ms)) return l.first();
    const t = base.getByText(nombre);
    if (await visible(t, Math.min(ms, 800))) return t.first();
    return null;
  }

  /**
   * Pulsa el botón. Si no aparece: con `opcional` no hace nada; si no, pide a la persona
   * que lo pulse ella desde el cuadro.
   */
  async pulsar(
    nombre: RegExp,
    que: string,
    o: { opcional?: boolean; ms?: number; dentroDe?: Locator } = {},
  ) {
    if (que) await this.contar(`Buscando «${que}»`);
    let b = await this.boton(nombre, o.ms ?? 5_000, o.dentroDe);
    // Si no aparece como lo conoce, prueba lo que una persona pulsó otras veces.
    if (!b && que) {
      for (const texto of this.vivo?.aprendido(que) ?? []) {
        b = await this.boton(textoExacto(texto), 1_200, o.dentroDe);
        if (b) break;
      }
    }
    if (b) {
      await this.clic(b);
      await this.calmar(6_000);
      await pausa(900, 2_000);
      return true;
    }
    if (o.opcional) return false;
    await this.ayuda(
      `No encontré «${que}». Púlsalo tú en el cuadro y luego pulsa «Listo». La próxima vez lo buscaré ahí.`,
      undefined,
      que,
    );
    await this.calmar(6_000);
    return true;
  }

  /** El primer campo visible de los selectores. */
  async campo(selectores: string, ms = 4_000): Promise<Locator | null> {
    const l = this.page.locator(selectores);
    if (!(await visible(l, ms))) return null;
    const n = await l.count().catch(() => 0);
    for (let i = 0; i < n; i++) {
      if (
        await l
          .nth(i)
          .isVisible()
          .catch(() => false)
      )
        return l.nth(i);
    }
    return null;
  }

  /** Si hay captcha, lo muestra a la persona hasta que lo resuelva. */
  async resolverCaptcha(nombre: string) {
    if (!(await hayCaptcha(this.page))) return;
    await this.ayuda(
      `${nombre} pidió un captcha. Resuélvelo en el cuadro; el robot sigue solo cuando desaparezca (o pulsa «Listo»).`,
      async () => !(await hayCaptcha(this.page)),
    );
    await this.calmar();
  }

  async hayTexto(re: RegExp): Promise<boolean> {
    return re.test(normalizar(await this.texto()));
  }

  /**
   * Inicia sesión con el correo y la clave guardados en la web. Si la plataforma pide
   * un código, lo busca en los buzones (o en el proveedor); si no llega, o hay captcha,
   * se lo muestra a la persona para que lo resuelva.
   */
  async entrar(o: OpcionesEntrada) {
    const p = this.page;
    let ultimoEnvio = new Date(Date.now() - 60_000);
    let clavesEnviadas = 0;
    let codigosEnviados = 0;
    let sinReconocer = 0;
    for (let paso = 0; paso < 16; paso++) {
      await this.calmar(6_000);
      if (await o.dentro(p)) return;
      await this.resolverCaptcha(o.nombre);

      const codigo = await this.campo(o.campoCodigo, 400);
      if (codigo) {
        if (codigosEnviados >= 2) {
          await this.ayuda(
            `${o.nombre} no aceptó el código. Escribe tú el código del correo en el cuadro y pulsa «Listo».`,
            async () => o.dentro(p),
          );
          continue;
        }
        const c = await this.esperarCodigo(o.pedirCodigo, ultimoEnvio, o.esperaCodigoMs);
        if (!c) {
          await this.ayuda(
            `${o.nombre} pide un código y no llegó a los buzones. Escríbelo tú en el cuadro (míralo en el correo) y pulsa «Listo».`,
            async () => !(await this.campo(o.campoCodigo, 200)),
          );
          continue;
        }
        await pausa(800, 2_000);
        await this.teclear(codigo, c);
        codigosEnviados++;
        await pausa(500, 1_200);
        await this.pulsar(o.continuar, 'Continuar', { opcional: true, ms: 2_000 });
        continue;
      }

      const clave = await this.campo(o.campoClave, 400);
      if (clave) {
        if (clavesEnviadas > 0 && CLAVE_MAL.test(await this.texto())) {
          throw await this.error(
            'CLAVE_INCORRECTA',
            `${o.nombre} dice que la clave guardada en la web no es la correcta. Revísala en la cuenta; el robot no insiste para no bloquearla.`,
            'clave_incorrecta',
          );
        }
        if (clavesEnviadas >= 2) {
          await this.ayuda(
            `${o.nombre} volvió a pedir la clave. Revisa qué pasa en el cuadro, termina de entrar y pulsa «Listo».`,
            async () => o.dentro(p),
          );
          continue;
        }
        // A veces el correo va en la misma página que la clave.
        const correoJunto = await this.campo(o.campoCorreo, 200);
        if (correoJunto && (await correoJunto.inputValue().catch(() => '')).trim() === '') {
          await this.teclear(correoJunto, o.correo);
          await pausa(400, 900);
        }
        await this.teclear(clave, o.clave);
        if (o.recordar) {
          const r = p.locator(o.recordar);
          if (await visible(r, 200))
            await r
              .first()
              .check()
              .catch(() => undefined);
        }
        await pausa(500, 1_300);
        ultimoEnvio = new Date(Date.now() - 30_000);
        clavesEnviadas++;
        await this.pulsar(o.continuar, 'Iniciar sesión', { opcional: true, ms: 2_000 }).then(
          (ok) => (ok ? undefined : p.keyboard.press('Enter')),
        );
        continue;
      }

      const correo = await this.campo(o.campoCorreo, 400);
      if (correo) {
        const actual = (await correo.inputValue().catch(() => '')).trim().toLowerCase();
        if (actual !== o.correo.toLowerCase()) await this.teclear(correo, o.correo);
        await pausa(500, 1_300);
        ultimoEnvio = new Date(Date.now() - 30_000);
        await this.pulsar(o.continuar, 'Continuar', { opcional: true, ms: 2_000 }).then((ok) =>
          ok ? undefined : p.keyboard.press('Enter'),
        );
        continue;
      }

      if (
        o.enviarCodigo &&
        (await this.pulsar(o.enviarCodigo, 'Enviar código', { opcional: true, ms: 600 }))
      ) {
        ultimoEnvio = new Date(Date.now() - 30_000);
        continue;
      }

      // No reconoce la página: se espera un poco y, si sigue igual, se pide ayuda.
      sinReconocer++;
      if (sinReconocer >= 3) {
        await this.ayuda(
          `No reconocí esta página de ${o.nombre}. Termina de iniciar sesión en el cuadro y pulsa «Listo».`,
          async () => o.dentro(p),
        );
        sinReconocer = 0;
      } else {
        await pausa(2_000, 3_500);
      }
    }
    if (!(await o.dentro(p))) {
      throw await this.error('ENTRADA', `No se pudo iniciar sesión en ${o.nombre}.`, 'no_entro');
    }
  }

  /** Espera el correo con el código (o lo pide al proveedor). null si no llega a tiempo. */
  async esperarCodigo(
    pedir: (desde: Date) => Promise<string | null>,
    desde: Date,
    ms = 120_000,
  ): Promise<string | null> {
    const limite = Date.now() + ms * Math.max(ritmo, 0.05);
    await pausa(6_000, 9_000);
    while (Date.now() < limite) {
      const c = await pedir(desde).catch(() => null);
      if (c) return c;
      await pausa(6_000, 10_000);
    }
    return null;
  }
}

/** Lo poco del DOM que se usa dentro del navegador (la API no carga los tipos del DOM). */
interface ElementoDom {
  getBoundingClientRect(): { width: number; height: number };
  getAttribute(n: string): string | null;
  innerText: string;
  querySelector(s: string): ElementoDom | null;
}

/** Botones que hay en la lista de perfiles y no son un perfil. */
const NO_ES_PERFIL =
  /^(agregar|anadir|añadir|nuevo|crear|add|new|editar|edit|administrar|manage|listo|done|cancelar|cancel|volver|back|cerrar|close|guardar|save|ver todos|ayuda|help)\b/i;

/** Limpia el nombre que da el lector de pantalla: «Perfil de Ana, bloqueado» → «Ana». */
export function limpiarNombrePerfil(crudo: string): { nombre: string; conPin: boolean | null } {
  let t = crudo.replace(/\s+/g, ' ').trim();
  const conPin = /\b(pin|bloquead[oa]|locked|con candado|protegid[oa])\b/i.test(t) ? true : null;
  t = t
    .replace(/^(editar|edit)\s+(el\s+)?(perfil\s+)?(de\s+)?/i, '')
    // «Perfil de Ana» → «Ana», pero «Perfil 3» (un perfil sin cliente) se queda así.
    .replace(/^(perfil|profile)\s+(de\s+|of\s+)?(?!\d+\s*$)/i, '')
    .replace(
      /[,.·-]?\s*(perfil\s+)?(bloquead[oa]|con pin|locked|pin protected|protegid[oa]( con pin)?|con candado).*$/i,
      '',
    )
    .replace(/[,.·-]?\s*(perfil|profile)\s*$/i, '')
    .trim();
  return { nombre: t.slice(0, 30), conPin };
}

/**
 * Nombres de los perfiles en el orden en que se ven. `selectores`: las tarjetas de perfil
 * de la plataforma. Se usa el nombre accesible (aria-label) o el texto visible.
 */
export async function leerTarjetasPerfiles(
  page: Page,
  selectores: string,
): Promise<{ nombre: string; conPin: boolean | null }[]> {
  const crudos: { nombre: string; candado: boolean }[] = await page
    .locator(selectores)
    .evaluateAll((els) =>
      els
        .filter((el) => {
          const r = (el as unknown as ElementoDom).getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((el) => {
          const h = el as unknown as ElementoDom;
          const nombre =
            h.getAttribute('aria-label') ||
            h.getAttribute('title') ||
            h.innerText ||
            h.querySelector('img')?.getAttribute('alt') ||
            '';
          const candado = !!h.querySelector(
            '[data-testid*="lock" i], [aria-label*="lock" i], [aria-label*="bloque" i], [class*="lock" i], [class*="pin" i]',
          );
          return { nombre, candado };
        }),
    )
    .catch(() => []);
  const vistos = new Set<string>();
  const r: { nombre: string; conPin: boolean | null }[] = [];
  for (const c of crudos) {
    const primera =
      c.nombre
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)[0] ?? '';
    if (!primera || NO_ES_PERFIL.test(primera)) continue;
    const l = limpiarNombrePerfil(primera);
    if (!l.nombre) continue;
    const k = l.nombre.toLowerCase();
    if (vistos.has(k)) continue;
    vistos.add(k);
    r.push({ nombre: l.nombre, conPin: c.candado ? true : l.conPin });
  }
  return r.slice(0, 12);
}

/**
 * En «¿Quién está mirando?» elige un perfil para seguir: primero uno sin PIN. Si todos
 * tienen PIN (o igual lo pide), escribe el PIN guardado en el panel para ese perfil; si
 * no hay PIN guardado, pide a la persona que lo escriba en el cuadro.
 */
export async function elegirPerfil(
  n: Navegante,
  o: {
    tarjetas: string;
    campoPin: string;
    plataforma: string;
    pinDe?: (nombre: string) => Promise<string | null>;
  },
) {
  const tarjetas = n.page.locator(o.tarjetas);
  const total = Math.min(await tarjetas.count().catch(() => 0), 12);
  let elegida: Locator | null = null;
  let nombreElegido = '';
  let primera: { t: Locator; nombre: string } | null = null;
  for (let i = 0; i < total; i++) {
    const t = tarjetas.nth(i);
    if (!(await t.isVisible().catch(() => false))) continue;
    const crudo = (
      (await t.getAttribute('aria-label').catch(() => null)) ||
      (await t.innerText({ timeout: 500 }).catch(() => '')) ||
      ''
    ).trim();
    const { nombre, conPin } = limpiarNombrePerfil(crudo.split('\n')[0] ?? '');
    if (!nombre || NO_ES_PERFIL.test(nombre)) continue;
    const candado = await t
      .locator('[data-testid*="lock" i], [aria-label*="lock" i], [class*="lock" i]')
      .count()
      .catch(() => 0);
    if (!primera) primera = { t, nombre };
    if (!candado && !conPin && !/bloquead|locked/i.test(crudo)) {
      elegida = t;
      nombreElegido = nombre;
      break;
    }
  }
  if (!elegida && primera) {
    elegida = primera.t;
    nombreElegido = primera.nombre;
  }
  if (!elegida) return;
  await n.clic(elegida);
  await n.calmar();
  await pausa(800, 1_600);
  const campo = await n.campo(o.campoPin, 2_000);
  if (!campo) return;
  const pin = (await o.pinDe?.(nombreElegido).catch(() => null)) ?? null;
  if (pin) {
    await n.clic(campo);
    await campo.fill('').catch(() => undefined);
    for (const digito of pin) {
      await n.page.keyboard.type(digito, { delay: Math.round(azar(80, 160)) });
      await pausa(120, 300);
    }
    await pausa(400, 900);
    await n.pulsar(/^(continuar|continue|listo|done|entrar|enter|aceptar|ok)$/i, 'Continuar', {
      opcional: true,
      ms: 1_500,
    });
    await n.calmar();
    if (!(await n.campo(o.campoPin, 1_500))) return;
  }
  await n.ayuda(
    pin
      ? `${o.plataforma} no aceptó el PIN guardado en la web para «${nombreElegido}». Escribe el PIN correcto en el cuadro y pulsa «Listo».`
      : `El perfil «${nombreElegido}» pide PIN y no está guardado en la web. Escríbelo en el cuadro y pulsa «Listo».`,
    async () => !(await n.campo(o.campoPin, 200)),
  );
}
