import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { DiagnosticoSpotify } from '@nv/shared';
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  Locator,
  Page,
} from 'playwright-core';
import { tapar } from './extraer-proveedor.js';
import { avisoSinSalida, salidaDe } from '../robot/salida-robot.js';
import { RobotProveedor } from './robot-proveedor.js';

/**
 * Entra a una cuenta Spotify con el código de inicio de sesión que llega al correo
 * y copia el texto de la página de la cuenta y la del plan familiar. Solo lee:
 * nunca cambia nada dentro de Spotify. Usa el mismo navegador que el robot de
 * ikercuentas y se comporta como una persona (teclea con pausas, mueve el mouse).
 * Nunca escribe en registros el correo, el código ni las cookies.
 * En las pruebas se reemplaza por uno falso.
 */

export interface PedidoSpotify {
  correo: string;
  /** Cookies guardadas (JSON de Playwright), o null para entrar de cero. */
  sesion: string | null;
  /** Busca en los buzones el código que Spotify mandó desde `desde`. null si no llegó. */
  pedirCodigo: (desde: Date) => Promise<string | null>;
  /**
   * Proxy y país a usar (SPOTIFY_PROXY / SPOTIFY_PROXY_PAIS). El guardado en el panel
   * manda sobre el del .env del servidor. Sin esto se leen las variables del servidor.
   */
  entorno?: NodeJS.ProcessEnv;
  /**
   * Si Spotify pide un captcha, deja la página a una persona para que lo resuelva
   * desde el panel. true cuando ya no hay captcha; false si se acabó el tiempo.
   * Sin esto, ante un captcha el robot se detiene.
   */
  resolverCaptcha?: (page: Page) => Promise<boolean>;
}

export interface PaginasSpotify {
  textoCuenta: string;
  textoFamilia: string;
  /** Personas que se vieron en la lista del plan familiar, si se pudo contar. */
  miembrosContados: number | null;
  /** Cookies para la próxima vez. */
  sesion: string;
  diagnostico: DiagnosticoSpotify;
}

/** Acción dentro de la cuenta. La clave actual y la nueva solo para cambiar_clave. */
export type AccionRobotSpotify =
  | { tipo: 'cerrar_sesiones' }
  | { tipo: 'quitar_apps' }
  | { tipo: 'cambiar_clave'; claveActual: string; claveNueva: string };

export interface ResultadoAccionSpotify {
  /** Qué pasó, para mostrar en el panel (sin claves). */
  mensaje: string;
  /**
   * false si la acción se envió pero no se pudo confirmar (p. ej. la página tardó tras
   * guardar la clave): puede que sí se haya hecho.
   */
  confirmada: boolean;
  /** Cookies para la próxima vez; null si la sesión ya no sirve (tras cerrar sesiones). */
  sesion: string | null;
  diagnostico: DiagnosticoSpotify;
}

export type MotivoErrorSpotify =
  | 'CAPTCHA'
  | 'SIN_CODIGO'
  | 'ENTRADA'
  | 'NAVEGADOR'
  | 'LECTURA'
  /** Entró, pero la acción pedida no se pudo hacer (Spotify la rechazó o no apareció). */
  | 'ACCION';

/** Error con un mensaje que se puede mostrar al equipo (sin datos sensibles). */
export class ErrorSpotify extends Error {
  constructor(
    readonly motivo: MotivoErrorSpotify,
    mensaje: string,
    readonly diagnostico: DiagnosticoSpotify | null = null,
  ) {
    super(mensaje);
  }
}

export interface UrlsSpotify {
  cuenta: string;
  familia: string;
  plan: string;
  login: string;
  /** Apps con acceso a la cuenta. */
  apps: string;
  /** Cambiar contraseña. */
  clave: string;
  /** Cerrar sesión en todas partes (si no aparece el botón en la cuenta). */
  cerrarSesiones: string;
}

const CUENTA = 'https://www.spotify.com/account/overview/';
/**
 * Proxy residencial por el que sale el robot de Spotify (SPOTIFY_PROXY en .env.produccion),
 * p. ej. «http://usuario:clave@geo.iproyal.com:12321». Sin él, sale con la IP del servidor,
 * y Spotify le pone captcha a los inicios de sesión desde servidores.
 * Con IPRoyal se pide una IP fija durante cada cuenta («_session-…_lifetime-30m») y, si se
 * indica SPOTIFY_PROXY_PAIS (p. ej. «ve»), una IP de ese país. Devuelve null si no hay proxy.
 */
export function proxySpotify(
  entorno: NodeJS.ProcessEnv = process.env,
  sesion: string = randomBytes(4).toString('hex'),
  /** El país dado manda sobre el que ya traiga la dirección (robot de Disney+/Prime). */
  cambiarPais = false,
): BrowserContextOptions['proxy'] | null {
  const u = leerProxy(entorno['SPOTIFY_PROXY']);
  if (!u) return null;
  let usuario = u.usuario;
  let clave = u.clave;
  const pais = entorno['SPOTIFY_PROXY_PAIS']?.trim().toLowerCase();
  const conPais = Boolean(pais && /^[a-z]{2}$/.test(pais));
  if (conPais && cambiarPais) {
    clave = clave.replace(/_country-[a-z]{2}/i, '');
    usuario = usuario.replace(/__cr\.[a-z]{2}(?:,[a-z]{2})*/i, '');
  }
  if (/iproyal/i.test(u.host) && clave) {
    if (conPais && !/_country-/i.test(clave)) clave += `_country-${pais}`;
    if (!/_session-/i.test(clave)) clave += `_session-${sesion}_lifetime-30m`;
  }
  // DataImpulse: el país va en el usuario («usuario__cr.in»). La IP fija la da el puerto
  // (10000 en adelante); el 823 cambia de IP en cada pedido.
  if (/dataimpulse/i.test(u.host) && usuario && conPais && !/__cr\./i.test(usuario)) {
    usuario += `__cr.${pais}`;
  }
  return {
    server: `${u.protocolo}//${u.host}`,
    ...(usuario ? { username: usuario } : {}),
    ...(clave ? { password: clave } : {}),
  };
}

/**
 * Lee la dirección del proxy: «http://usuario:clave@host:puerto», «host:puerto» o
 * «host:puerto:usuario:clave» (como la copian algunos paneles). null si no se entiende.
 */
export function leerProxy(
  texto: string | undefined,
): { protocolo: string; host: string; usuario: string; clave: string } | null {
  const crudo = texto?.trim();
  if (!crudo) return null;
  const partes = crudo.split(':');
  if (!/^[a-z0-9]+:\/\//i.test(crudo) && !crudo.includes('@') && partes.length === 4) {
    const [h, puerto, usuario, clave] = partes as [string, string, string, string];
    if (!/^\d+$/.test(puerto)) return null;
    return { protocolo: 'http:', host: `${h}:${puerto}`, usuario, clave };
  }
  let u: URL;
  try {
    u = new URL(/^[a-z0-9]+:\/\//i.test(crudo) ? crudo : `http://${crudo}`);
  } catch {
    return null;
  }
  if (!u.hostname) return null;
  return {
    protocolo: u.protocol,
    host: u.host,
    usuario: decodeURIComponent(u.username),
    clave: decodeURIComponent(u.password),
  };
}

/** Zona horaria del navegador según el país del proxy, para que coincida con la IP. */
const ZONAS: Record<string, string> = {
  in: 'Asia/Kolkata',
  ve: 'America/Caracas',
  co: 'America/Bogota',
  us: 'America/New_York',
  mx: 'America/Mexico_City',
  br: 'America/Sao_Paulo',
  es: 'Europe/Madrid',
};
export const zonaSpotify = (entorno: NodeJS.ProcessEnv = process.env) =>
  (entorno['SPOTIFY_PROXY']?.trim() &&
    ZONAS[entorno['SPOTIFY_PROXY_PAIS']?.trim().toLowerCase() ?? '']) ||
  'America/Caracas';

export const URLS_SPOTIFY: UrlsSpotify = {
  cuenta: CUENTA,
  familia: 'https://www.spotify.com/account/family/',
  plan: 'https://www.spotify.com/account/subscription/',
  login: `https://accounts.spotify.com/es/login?continue=${encodeURIComponent(CUENTA)}`,
  apps: 'https://www.spotify.com/account/apps/',
  clave: 'https://www.spotify.com/account/change-password/',
  cerrarSesiones: 'https://www.spotify.com/account/sign-out-everywhere/',
};
/** Cuánto se espera el correo con el código. */
const ESPERA_CODIGO_MS = 150_000;

const CAMPO_CORREO = '#login-username, input[data-testid="login-username"], input[name="username"]';
const CAMPO_CLAVE = '#login-password, input[data-testid="login-password"], input[type="password"]';
const CAMPO_CODIGO = [
  'input[autocomplete="one-time-code"]',
  'input[data-testid*="otp" i]',
  'input[name*="code" i]',
  'input[id*="code" i]',
  'input[inputmode="numeric"]',
].join(', ');
const SIN_CLAVE =
  /sin contrase[nñ]a|without (a )?password|c[oó]digo de 6|6-digit code|enviar (un )?c[oó]digo|send (a )?code|con un c[oó]digo|with a code/i;
const CONTINUAR =
  /^(continuar|continue|siguiente|next|iniciar sesi[oó]n|log ?in|entrar|enviar|submit)$/i;
/** Aviso que Spotify muestra cuando su filtro anti-robots rechaza el inicio de sesión. */
const RECHAZO =
  /ha habido un error|se ha producido un error|something went wrong|an error (has )?occurred|int[eé]ntalo de nuevo/i;
const CERRAR_TODAS =
  /cerrar sesi[oó]n en todas partes|sign out everywhere|cerrar sesi[oó]n en todos/i;
const SESIONES_CERRADAS =
  /(se ha|has|se) cerrado (la )?sesi[oó]n|signed out|cerraste (la )?sesi[oó]n en todas/i;
const QUITAR_ACCESO = /quitar (el )?acceso|remove access|revocar|revoke/i;
const GUARDAR_CLAVE =
  /establecer (la )?(nueva )?contrase[nñ]a|set new password|cambiar contrase[nñ]a|change password|guardar|save/i;
const CLAVE_CAMBIADA =
  /contrase[nñ]a (se ha |fue |ha sido )?(actualizad|cambiad|guardad)|password (has been |was )?(updated|changed|saved)/i;
const CLAVE_RECHAZADA =
  /incorrect|no coincide|do(es)?n[’']?t match|no es v[aá]lid|not valid|invalid|demasiado (corta|d[eé]bil)|too (short|weak)/i;
const CAPTCHA = /captcha|no eres un robot|not a robot|verifica que eres|challenge/i;

const azar = (min: number, max: number) => min + Math.random() * (max - min);
/** Multiplica todas las pausas (en las pruebas se acorta). */
let ritmo = 1;
export const ritmoSpotify = (r: number) => {
  ritmo = r;
};
const pausa = (min: number, max: number) =>
  new Promise((r) => setTimeout(r, Math.round(azar(min, max) * ritmo)));

function sinConsulta(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`;
  } catch {
    return '';
  }
}

async function textoDe(page: Page): Promise<string> {
  return page
    .locator('main')
    .first()
    .innerText({ timeout: 8_000 })
    .catch(() => page.locator('body').innerText({ timeout: 8_000 }))
    .catch(() => '');
}

async function diagnosticoDe(page: Page, paso: string): Promise<DiagnosticoSpotify> {
  const texto = await textoDe(page);
  return {
    paso,
    url: sinConsulta(page.url()),
    textos: texto
      .split(/\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 1)
      .slice(0, 40)
      .map(tapar),
    en: new Date().toISOString(),
  };
}

/** Mueve el mouse hasta el elemento como lo haría una persona y hace clic. */
async function clicHumano(page: Page, el: Locator) {
  await el.scrollIntoViewIfNeeded().catch(() => undefined);
  const caja = await el.boundingBox().catch(() => null);
  if (caja) {
    await page.mouse.move(
      caja.x + caja.width * azar(0.3, 0.7),
      caja.y + caja.height * azar(0.3, 0.7),
      { steps: Math.round(azar(8, 20)) },
    );
    await pausa(150, 450);
  }
  await el.click({ delay: Math.round(azar(40, 120)) });
}

/** Escribe letra por letra con pausas irregulares. */
/** User-Agent de Chrome en Linux con la versión real del navegador del servidor. */
function agenteDe(navegador: Browser): string {
  const mayor = /^(\d+)/.exec(navegador.version())?.[1] ?? '140';
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${mayor}.0.0.0 Safari/537.36`;
}

/** ¿Spotify respondió con su aviso de error (rechazo del filtro anti-robots)? */
async function hayRechazo(page: Page): Promise<boolean> {
  const aviso = page
    .locator('[data-encore-id="banner"], [role="alert"], [aria-live]')
    .filter({ hasText: RECHAZO });
  if (await visible(aviso, 500)) return true;
  return RECHAZO.test(await textoDe(page));
}

async function teclear(page: Page, el: Locator, texto: string) {
  await clicHumano(page, el);
  await pausa(250, 700);
  for (const letra of texto) {
    await page.keyboard.type(letra, { delay: Math.round(azar(60, 180) * ritmo) });
    if (Math.random() < 0.08) await pausa(300, 800);
  }
}

async function visible(l: Locator, ms = 1_500): Promise<boolean> {
  return l
    .first()
    .waitFor({ state: 'visible', timeout: ms })
    .then(() => true)
    .catch(() => false);
}

/** Avisos legales de reCAPTCHA que salen siempre al pie del inicio de sesión: no son un reto. */
const AVISO_RECAPTCHA =
  /protegid[oa] por recaptcha|protected by recaptcha|recaptcha.*(google|privacidad|privacy|t[eé]rminos|terms)/i;

/**
 * ¿Spotify está pidiendo de verdad un captcha? El inicio de sesión carga siempre un
 * reCAPTCHA invisible (y su aviso al pie): eso no cuenta. Cuenta solo la página de reto,
 * un recuadro de captcha visible y de tamaño real, o un texto que lo pida.
 */
export async function hayCaptcha(page: Page): Promise<boolean> {
  if (/challenge\.spotify\.com/i.test(page.url())) return true;
  const marcos = page.locator(
    'iframe[src*="captcha" i], iframe[title*="captcha" i], iframe[src*="arkoselabs" i], iframe[src*="funcaptcha" i]',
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
  return CAPTCHA.test(lineas.join('\n')) && !/account|cuenta/i.test(sinConsulta(page.url()));
}

/** ¿Está en las páginas de la cuenta (ya entró)? */
const enLaCuenta = (page: Page) =>
  /\/([a-z-]+\/)?account\//i.test(sinConsulta(page.url()).replace(/^[^/]+/, ''));

@Injectable()
export class RobotSpotify {
  /** Direcciones de Spotify (en las pruebas, las de un sitio falso). */
  urls: UrlsSpotify = URLS_SPOTIFY;

  constructor(@Inject(RobotProveedor) private readonly base: RobotProveedor) {}

  /** Dónde se pregunta la IP de salida al probar el proxy (en las pruebas, un sitio falso). */
  urlIp = 'https://ipinfo.io/json';

  /**
   * Sale por el proxy y pregunta la IP con la que se ve, sin entrar a Spotify.
   * Los errores no llevan la dirección del proxy (tiene la clave).
   */
  probarProxy(
    entorno: NodeJS.ProcessEnv,
    /** El robot de Disney+/Prime usa el país de su plataforma (ver proxySpotify). */
    cambiarPais = false,
  ): Promise<{ ip: string | null; pais: string | null }> {
    return this.base.usarNavegador(async (navegador) => {
      const salida = salidaDe(entorno);
      const proxy = proxySpotify(entorno, undefined, cambiarPais);
      if (!proxy && salida !== 'servidor') {
        throw new ErrorSpotify('NAVEGADOR', 'No hay proxy guardado.');
      }
      const ctx = await navegador.newContext(proxy ? { proxy } : {});
      try {
        const page = await ctx.newPage();
        const r = await page.goto(this.urlIp, { timeout: 30_000 }).catch(() => null);
        if (!r || !r.ok()) {
          throw new ErrorSpotify('NAVEGADOR', avisoSinSalida(salida));
        }
        let datos: { ip?: unknown; country?: unknown } = {};
        try {
          datos = JSON.parse(await page.innerText('body')) as typeof datos;
        } catch {
          datos = {};
        }
        return {
          ip: typeof datos.ip === 'string' ? datos.ip.slice(0, 60) : null,
          pais: typeof datos.country === 'string' ? datos.country.slice(0, 2).toLowerCase() : null,
        };
      } finally {
        await ctx.close().catch(() => undefined);
      }
    });
  }

  /** Entra (o reusa la sesión) y copia las páginas de la cuenta y del plan. Un pedido a la vez. */
  revisar(p: PedidoSpotify): Promise<PaginasSpotify> {
    // Si puede quedarse esperando a que alguien resuelva un captcha, no hace fila:
    // así no tranca los códigos del proveedor mientras tanto.
    return p.resolverCaptcha
      ? this.base.usarNavegadorAparte((n) => this.revisarCon(n, p))
      : this.base.usarNavegador((n) => this.revisarCon(n, p));
  }

  /** Entra a la cuenta y hace una acción (cerrar sesiones, quitar apps, cambiar clave). */
  accion(p: PedidoSpotify, a: AccionRobotSpotify): Promise<ResultadoAccionSpotify> {
    const hacer = (n: Browser) => this.accionCon(n, p, a);
    return p.resolverCaptcha
      ? this.base.usarNavegadorAparte(hacer)
      : this.base.usarNavegador(hacer);
  }

  private async accionCon(
    navegador: Browser,
    p: PedidoSpotify,
    a: AccionRobotSpotify,
  ): Promise<ResultadoAccionSpotify> {
    const ctx = await this.contexto(navegador, p);
    try {
      const page = await this.abrirCuenta(ctx, p);
      await pausa(1_500, 3_000);
      const r =
        a.tipo === 'cerrar_sesiones'
          ? await this.cerrarSesiones(page, p)
          : a.tipo === 'quitar_apps'
            ? await this.quitarApps(page, p)
            : await this.cambiarClave(page, p, a.claveActual, a.claveNueva);
      return {
        ...r,
        sesion:
          a.tipo === 'cerrar_sesiones'
            ? null
            : await ctx
                .storageState()
                .then((e) => JSON.stringify(e))
                .catch(() => null),
        diagnostico: await diagnosticoDe(page, a.tipo),
      };
    } catch (err) {
      if (err instanceof ErrorSpotify) throw err;
      throw new ErrorSpotify('LECTURA', 'Spotify tardó demasiado o cambió su página.');
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }

  private async ir(page: Page, url: string) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
    await pausa(1_500, 3_000);
  }

  /** «Cerrar sesión en todas partes»: saca la cuenta de todos los dispositivos. */
  private async cerrarSesiones(
    page: Page,
    p: PedidoSpotify,
  ): Promise<{ mensaje: string; confirmada: boolean }> {
    const boton = () =>
      page
        .getByRole('button', { name: CERRAR_TODAS })
        .or(page.getByRole('link', { name: CERRAR_TODAS }));
    if (!(await visible(boton(), 4_000))) await this.ir(page, this.urls.cerrarSesiones);
    await this.atenderCaptcha(page, p);
    if (!(await visible(boton(), 8_000))) {
      throw new ErrorSpotify(
        'ACCION',
        'No apareció el botón «Cerrar sesión en todas partes».',
        await diagnosticoDe(page, 'sin_cerrar_sesiones'),
      );
    }
    // El enlace de la cuenta lleva a una página con el botón de verdad: hasta dos clics.
    for (let i = 0; i < 2 && (await visible(boton(), 2_000)); i++) {
      await clicHumano(page, boton().first());
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      await pausa(1_500, 3_000);
    }
    // A veces pide confirmar en un recuadro.
    const confirmar = page
      .getByRole('dialog')
      .getByRole('button', { name: /cerrar sesi[oó]n|sign out|confirmar|confirm|s[ií]/i });
    if (await visible(confirmar, 3_000)) {
      await clicHumano(page, confirmar.first());
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      await pausa(1_500, 3_000);
    }
    const texto = await textoDe(page);
    const fuera =
      SESIONES_CERRADAS.test(texto) ||
      /accounts\.spotify\.com|\/login/i.test(sinConsulta(page.url())) ||
      (await visible(page.locator(CAMPO_CORREO), 1_000));
    return fuera
      ? { mensaje: 'Se cerró la sesión en todos los dispositivos.', confirmada: true }
      : {
          mensaje: 'Se pulsó «Cerrar sesión en todas partes», pero Spotify no lo confirmó.',
          confirmada: false,
        };
  }

  /** Quita el acceso de todas las apps conectadas a la cuenta. */
  private async quitarApps(
    page: Page,
    p: PedidoSpotify,
  ): Promise<{ mensaje: string; confirmada: boolean }> {
    await this.ir(page, this.urls.apps);
    await this.atenderCaptcha(page, p);
    if (!enLaCuenta(page)) {
      throw new ErrorSpotify(
        'ACCION',
        'No se pudo abrir la página de apps de la cuenta.',
        await diagnosticoDe(page, 'sin_apps'),
      );
    }
    const botones = () => page.getByRole('button', { name: QUITAR_ACCESO });
    let quitadas = 0;
    for (let i = 0; i < 40; i++) {
      const antes = await botones().count();
      if (antes === 0) break;
      await clicHumano(page, botones().first());
      await pausa(800, 1_600);
      const confirmar = page
        .getByRole('dialog')
        .getByRole('button', { name: /quitar|remove|revocar|revoke|confirmar|confirm|s[ií]/i });
      if (await visible(confirmar, 2_000)) await clicHumano(page, confirmar.first());
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      await pausa(1_000, 2_000);
      const despues = await botones().count();
      if (despues >= antes) {
        throw new ErrorSpotify(
          'ACCION',
          quitadas
            ? `Se quitaron ${quitadas} apps, pero la siguiente no se dejó quitar.`
            : 'Spotify no dejó quitar el acceso de la app.',
          await diagnosticoDe(page, 'apps_sin_quitar'),
        );
      }
      quitadas += antes - despues;
    }
    return {
      mensaje:
        quitadas === 0
          ? 'No había apps conectadas.'
          : quitadas === 1
            ? 'Se quitó el acceso a 1 app.'
            : `Se quitó el acceso a ${quitadas} apps.`,
      confirmada: true,
    };
  }

  /** Cambia la contraseña: escribe la actual y la nueva (dos veces) y la guarda. */
  private async cambiarClave(
    page: Page,
    p: PedidoSpotify,
    actual: string,
    nueva: string,
  ): Promise<{ mensaje: string; confirmada: boolean }> {
    await this.ir(page, this.urls.clave);
    await this.atenderCaptcha(page, p);
    const campos = page.locator('input[type="password"]');
    if (!(await visible(campos, 10_000))) {
      throw new ErrorSpotify(
        'ACCION',
        'No apareció el formulario para cambiar la contraseña.',
        await diagnosticoDe(page, 'sin_formulario_clave'),
      );
    }
    const n = await campos.count();
    if (n !== 2 && n !== 3) {
      throw new ErrorSpotify(
        'ACCION',
        'El formulario de la contraseña no es el esperado; no se tocó nada.',
        await diagnosticoDe(page, 'formulario_clave_raro'),
      );
    }
    const valores = n === 3 ? [actual, nueva, nueva] : [nueva, nueva];
    for (let i = 0; i < n; i++) {
      await teclear(page, campos.nth(i), valores[i]!);
      if (
        (await campos
          .nth(i)
          .inputValue()
          .catch(() => '')) !== valores[i]
      ) {
        await campos.nth(i).fill(valores[i]!);
      }
      await pausa(500, 1_200);
    }
    const guardar = page
      .locator('button[type="submit"]')
      .or(page.getByRole('button', { name: GUARDAR_CLAVE }));
    if (!(await visible(guardar, 4_000))) {
      throw new ErrorSpotify(
        'ACCION',
        'No apareció el botón para guardar la contraseña; no se cambió.',
        await diagnosticoDe(page, 'sin_boton_clave'),
      );
    }
    await clicHumano(page, guardar.first());
    // Desde aquí puede que ya se haya cambiado: ante la duda no se da por fallida.
    try {
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await pausa(2_000, 3_500);
      if (await this.atenderCaptcha(page, p)) await pausa(1_500, 3_000);
      const texto = await textoDe(page);
      if (CLAVE_CAMBIADA.test(texto)) {
        return { mensaje: 'Se cambió la contraseña en Spotify.', confirmada: true };
      }
      if (CLAVE_RECHAZADA.test(texto)) {
        throw new ErrorSpotify(
          'ACCION',
          'Spotify no aceptó el cambio (clave actual incorrecta o la nueva no cumple sus reglas). No se cambió.',
          await diagnosticoDe(page, 'clave_rechazada'),
        );
      }
    } catch (err) {
      if (err instanceof ErrorSpotify && err.motivo === 'ACCION') throw err;
    }
    return {
      mensaje: 'Se envió la contraseña nueva, pero Spotify no mostró la confirmación.',
      confirmada: false,
    };
  }

  /**
   * Si hay captcha: lo pasa a una persona (si se puede) o se detiene.
   * true si había uno y ya se resolvió; false si no había.
   */
  private async atenderCaptcha(page: Page, p: PedidoSpotify): Promise<boolean> {
    if (!(await hayCaptcha(page))) return false;
    if (p.resolverCaptcha && (await p.resolverCaptcha(page))) {
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      await pausa(1_000, 2_000);
      return true;
    }
    throw new ErrorSpotify(
      'CAPTCHA',
      p.resolverCaptcha
        ? 'Spotify pidió un captcha y nadie lo resolvió a tiempo. Prueba de nuevo.'
        : 'Spotify pidió un captcha. Se detuvo para no insistir; prueba más tarde.',
      await diagnosticoDe(page, 'captcha'),
    );
  }

  /** Contexto nuevo con el proxy, la zona y la sesión guardada de la cuenta. */
  private async contexto(navegador: Browser, p: PedidoSpotify): Promise<BrowserContext> {
    let estado: BrowserContextOptions['storageState'];
    try {
      estado = p.sesion ? JSON.parse(p.sesion) : undefined;
    } catch {
      estado = undefined;
    }
    let ctx: BrowserContext;
    try {
      const proxy = proxySpotify(p.entorno);
      ctx = await navegador.newContext({
        ...(proxy ? { proxy } : {}),
        storageState: estado,
        locale: 'es-419',
        timezoneId: zonaSpotify(p.entorno),
        viewport: { width: 1366, height: 768 },
        extraHTTPHeaders: { 'Accept-Language': 'es-419,es;q=0.9,en;q=0.6' },
        // La misma versión y sistema que el navegador real: si no cuadran, el filtro
        // anti-robots de Spotify lo nota y responde «Ha habido un error».
        userAgent: agenteDe(navegador),
      });
      await ctx.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => undefined });
      });
    } catch {
      throw new ErrorSpotify('NAVEGADOR', 'No se pudo abrir el navegador del servidor.');
    }
    ctx.setDefaultTimeout(20_000);
    return ctx;
  }

  /** Abre la cuenta (entrando con código si hace falta). */
  private async abrirCuenta(ctx: BrowserContext, p: PedidoSpotify): Promise<Page> {
    const page = await ctx.newPage();
    await page.goto(this.urls.cuenta, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
    await pausa(1_500, 3_500);
    if (!enLaCuenta(page)) await this.entrar(page, p);
    return page;
  }

  private async revisarCon(navegador: Browser, p: PedidoSpotify): Promise<PaginasSpotify> {
    const ctx = await this.contexto(navegador, p);
    try {
      const page = await this.abrirCuenta(ctx, p);

      const textoCuenta = await textoDe(page);
      await pausa(2_500, 6_000);
      await page.mouse.wheel(0, Math.round(azar(200, 600))).catch(() => undefined);
      await pausa(800, 2_000);

      // Algunas cuentas muestran la fecha solo en «Administrar tu plan».
      let textoPlan = '';
      if (!/\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\b20\d\d\b/.test(textoCuenta)) {
        await page.goto(this.urls.plan, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
        await pausa(2_000, 4_000);
        if (enLaCuenta(page)) textoPlan = await textoDe(page);
      }

      await page.goto(this.urls.familia, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      await pausa(2_000, 4_500);
      let textoFamilia = '';
      let miembrosContados: number | null = null;
      if (enLaCuenta(page)) {
        textoFamilia = await textoDe(page);
        const n = await page
          .locator('[data-testid*="member" i]:not([data-testid*="invite" i])')
          .count()
          .catch(() => 0);
        miembrosContados = n > 0 && n <= 6 ? n : null;
      }
      const diagnostico = await diagnosticoDe(page, 'leida');
      if (!textoCuenta.trim()) {
        throw new ErrorSpotify(
          'LECTURA',
          'Entró a Spotify, pero la página de la cuenta salió vacía.',
          diagnostico,
        );
      }
      return {
        textoCuenta: textoPlan ? `${textoCuenta}\n${textoPlan}` : textoCuenta,
        textoFamilia,
        miembrosContados,
        sesion: JSON.stringify(await ctx.storageState()),
        diagnostico,
      };
    } catch (err) {
      if (err instanceof ErrorSpotify) throw err;
      throw new ErrorSpotify('LECTURA', 'Spotify tardó demasiado o cambió su página.');
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }

  /** Inicio de sesión con el código de 6 dígitos que llega al correo. */
  private async entrar(page: Page, p: PedidoSpotify) {
    if (!(await visible(page.locator(CAMPO_CORREO), 1_000))) {
      await page.goto(this.urls.login, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      await pausa(1_500, 3_000);
    }
    if (await this.atenderCaptcha(page, p)) {
      // Tras el captcha Spotify vuelve al inicio de sesión (o ya entró).
      if (!enLaCuenta(page) && !(await visible(page.locator(CAMPO_CORREO), 3_000))) {
        await page.goto(this.urls.login, { waitUntil: 'domcontentloaded' });
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      }
      if (enLaCuenta(page)) return;
    }
    const correo = page.locator(CAMPO_CORREO).first();
    if (!(await visible(correo, 10_000))) {
      throw new ErrorSpotify(
        'ENTRADA',
        'No apareció el campo del correo en Spotify.',
        await diagnosticoDe(page, 'sin_campo_correo'),
      );
    }
    await teclear(page, correo, p.correo);
    // Si alguna letra se perdió, se escribe de nuevo completo.
    if ((await correo.inputValue().catch(() => '')).trim() !== p.correo) {
      await correo.fill(p.correo);
    }
    await pausa(600, 1_500);
    // El código se pide desde aquí: el correo que llegue antes no sirve.
    const desde = new Date(Date.now() - 30_000);
    await this.pulsarContinuar(page);
    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
    await pausa(1_500, 3_000);

    // «Ha habido un error»: se espera un poco y se pulsa Continuar una vez más.
    if (!(await visible(page.locator(CAMPO_CODIGO), 1_000)) && (await hayRechazo(page))) {
      await pausa(4_000, 8_000);
      if (await visible(correo, 1_000)) {
        if ((await correo.inputValue().catch(() => '')).trim() !== p.correo) {
          await correo.fill(p.correo);
        }
        await this.pulsarContinuar(page);
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
        await pausa(1_500, 3_000);
      }
      if (!(await visible(page.locator(CAMPO_CODIGO), 1_000)) && (await hayRechazo(page))) {
        // Se trata como captcha: no se insiste con las demás cuentas.
        throw new ErrorSpotify(
          'CAPTCHA',
          'Spotify respondió «Ha habido un error» al pulsar Continuar: su filtro anti-robots no dejó pasar. Se detuvo; prueba más tarde o usa «Pegar sesión».',
          await diagnosticoDe(page, 'rechazo'),
        );
      }
    }

    // Si pide la clave, se elige entrar con un código.
    if (!(await visible(page.locator(CAMPO_CODIGO), 2_000))) {
      const sinClave = page
        .getByRole('button', { name: SIN_CLAVE })
        .or(page.getByRole('link', { name: SIN_CLAVE }));
      if (await visible(sinClave, 4_000)) {
        await clicHumano(page, sinClave.first());
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
        await pausa(1_500, 3_000);
      } else if (await visible(page.locator(CAMPO_CLAVE), 1_000)) {
        throw new ErrorSpotify(
          'ENTRADA',
          'Spotify pidió la clave y no ofreció entrar con código.',
          await diagnosticoDe(page, 'pide_clave'),
        );
      }
    }
    // Captcha después de Continuar: resuelto, Spotify sigue al código o vuelve a pedir el correo.
    for (let intento = 0; intento < 2 && (await this.atenderCaptcha(page, p)); intento++) {
      if (await visible(page.locator(CAMPO_CODIGO), 3_000)) break;
      if (await visible(correo, 2_000)) {
        if ((await correo.inputValue().catch(() => '')).trim() !== p.correo) {
          await correo.fill(p.correo);
        }
        await this.pulsarContinuar(page);
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
        await pausa(1_500, 3_000);
      }
      const sinClave = page
        .getByRole('button', { name: SIN_CLAVE })
        .or(page.getByRole('link', { name: SIN_CLAVE }));
      if (!(await visible(page.locator(CAMPO_CODIGO), 2_000)) && (await visible(sinClave, 3_000))) {
        await clicHumano(page, sinClave.first());
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
        await pausa(1_500, 3_000);
      }
    }
    const campo = page.locator(CAMPO_CODIGO);
    if (!(await visible(campo, 15_000))) {
      throw new ErrorSpotify(
        'ENTRADA',
        'Spotify no mostró dónde escribir el código.',
        await diagnosticoDe(page, 'sin_campo_codigo'),
      );
    }

    const codigo = await this.esperarCodigo(p, desde);
    if (!codigo) {
      throw new ErrorSpotify(
        'SIN_CODIGO',
        'No llegó el código de Spotify a los buzones (nathanstreamingcodigos@ o info@). Revisa que estén agregados en «Buzones».',
        await diagnosticoDe(page, 'sin_codigo'),
      );
    }
    await pausa(1_000, 2_500);
    // Un campo por dígito o uno solo: al teclear, el foco pasa al siguiente.
    await teclear(page, campo.first(), codigo);
    await pausa(800, 1_800);
    if (!enLaCuenta(page)) await this.pulsarContinuar(page).catch(() => undefined);
    await page
      .waitForURL((u) => /\/([a-z-]+\/)?account\//i.test(u.pathname), { timeout: 25_000 })
      .catch(() => undefined);
    if (!enLaCuenta(page)) {
      // Algunas veces se queda en open.spotify.com o en el inicio: se va directo a la cuenta.
      await page.goto(this.urls.cuenta, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
    }
    if (!enLaCuenta(page)) {
      throw new ErrorSpotify(
        (await hayCaptcha(page)) ? 'CAPTCHA' : 'ENTRADA',
        'Spotify no dejó entrar con el código.',
        await diagnosticoDe(page, 'no_entro'),
      );
    }
    await pausa(1_500, 3_000);
  }

  private async pulsarContinuar(page: Page) {
    const boton = page.locator('#login-button, button[data-testid="login-button"]');
    if (await visible(boton, 1_500)) return clicHumano(page, boton.first());
    const otro = page.getByRole('button', { name: CONTINUAR });
    if (await visible(otro, 3_000)) return clicHumano(page, otro.first());
    await page.keyboard.press('Enter');
  }

  private async esperarCodigo(p: PedidoSpotify, desde: Date): Promise<string | null> {
    const limite = Date.now() + ESPERA_CODIGO_MS * Math.max(ritmo, 0.1);
    await pausa(8_000, 12_000);
    while (Date.now() < limite) {
      const c = await p.pedirCodigo(desde).catch(() => null);
      if (c) return c;
      await pausa(7_000, 11_000);
    }
    return null;
  }
}
