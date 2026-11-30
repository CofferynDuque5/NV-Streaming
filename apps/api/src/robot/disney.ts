import type { PerfilWeb } from '@nv/shared';
import type { Page } from 'playwright-core';
import { type AdaptadorPlataforma, type DatosCuenta, nombreExacto } from './adaptador.js';
import { leerCuenta } from './leer-plataformas.js';
import { leerTarjetasPerfiles, type Navegante, pausa, visible } from './navegante.js';

/** Direcciones de Disney+ (en las pruebas, las de un sitio falso). */
export interface UrlsDisney {
  /** Página de inicio: desde aquí se navega con los menús, como una persona. */
  inicio: string;
  login: string;
  cuenta: string;
  perfiles: string;
  editarPerfiles: string;
}

export const URLS_DISNEY: UrlsDisney = {
  inicio: 'https://www.disneyplus.com/',
  login: 'https://www.disneyplus.com/es-419/login',
  cuenta: 'https://www.disneyplus.com/es-419/account',
  perfiles: 'https://www.disneyplus.com/es-419/select-profile',
  editarPerfiles: 'https://www.disneyplus.com/es-419/edit-profiles',
};

const CAMPO_CORREO =
  'input[type="email"], input#email, input[name="email"], input[data-testid*="email" i]';
const CAMPO_CLAVE =
  'input[type="password"], input#password, input[name="password"], input[data-testid*="password" i]';
const CAMPO_CODIGO = [
  'input[autocomplete="one-time-code"]',
  'input[data-testid*="otp" i]',
  'input[data-testid*="passcode" i]',
  'input[name*="code" i]',
  'input[id*="otp" i]',
].join(', ');
const CAMPO_NOMBRE =
  'input[name*="profileName" i], input[id*="profileName" i], input[data-testid*="profile-name" i], input[aria-label*="nombre" i], input[aria-label*="name" i], input[placeholder*="nombre" i], input[type="text"]';
const CAMPO_PIN =
  'input[data-testid*="pin" i], input[name*="pin" i], input[id*="pin" i], input[maxlength="4"], input[inputmode="numeric"], input[type="tel"]';
const TARJETAS =
  '[data-testid*="profile-avatar" i], [data-testid*="profile-tile" i], [data-testid*="profile-item" i], main a[href*="profile" i], main button[aria-label]';

/** Botón del menú del perfil (arriba a la derecha). */
const MENU_PERFIL = [
  '[data-testid*="profile-menu" i]',
  '[data-testid*="account-menu" i]',
  '[data-testid*="avatar-button" i]',
  'header [aria-haspopup]',
  'nav [aria-haspopup]',
  'header [aria-label*="perfil" i]',
  'header [aria-label*="profile" i]',
  'header [aria-label*="cuenta" i]',
  'header [aria-label*="account" i]',
].join(', ');
/** Entradas de la página de la cuenta que llevan al detalle de la suscripción. */
const ENTRADA_SUSCRIPCION =
  /disney\s*\+|combo\s*\+|premium|est[aá]ndar|standard|b[aá]sico|basic|suscripci[oó]n|subscription|plan|facturaci[oó]n|billing|ver detalles|view details|administrar|gestionar|manage/i;
/** Página de error de Disney+ («Sorry, something went wrong»). */
const ERROR_DISNEY =
  /something went wrong|try again later|algo sali[oó] mal|se produjo un error|ocurri[oó] un error|int[eé]ntalo (de nuevo )?m[aá]s tarde|vuelve a intentarlo m[aá]s tarde/i;

const CONTINUAR =
  /^(continuar|continue|siguiente|next|iniciar sesi[oó]n|log ?in|entrar|enviar|submit|verificar|verify)$/i;
const GUARDAR = /^(guardar|save|listo|done|confirmar|confirm|continuar|continue)$/i;
const FUERA = /\/(login|enter-email|enter-password|identity|sign-?up|welcome|otp|passcode)/i;
const ADENTRO =
  /\/(home|select-profile|account|edit-profiles?|add-profile|browse|profiles?|movies|series)/i;

async function dentro(page: Page): Promise<boolean> {
  const ruta = (() => {
    try {
      return new URL(page.url()).pathname;
    } catch {
      return '';
    }
  })();
  if (FUERA.test(ruta) || !ADENTRO.test(ruta)) return false;
  // Sin campos de correo ni clave a la vista.
  const campos = page.locator(`${CAMPO_CORREO}, ${CAMPO_CLAVE}`);
  return !(await visible(campos, 300));
}

/** Robot de Disney+: entra con la clave de la web (y el código si lo pide). */
export class AdaptadorDisney implements AdaptadorPlataforma {
  readonly plataforma = 'disney' as const;
  readonly nombre = 'Disney+';

  constructor(readonly urls: UrlsDisney = URLS_DISNEY) {}

  async entrar(n: Navegante, d: DatosCuenta) {
    // Se empieza por el inicio, como una persona: ir directo a una página interna sin
    // pasar por el sitio a veces termina en «Sorry, something went wrong».
    await n.ir(this.urls.inicio);
    await this.salirDelError(n);
    if (await dentro(n.page)) return this.pasarSelector(n);
    if (!(await n.campo(`${CAMPO_CORREO}, ${CAMPO_CLAVE}, ${CAMPO_CODIGO}`, 3_000))) {
      const boton = await n.pulsar(
        /^(iniciar sesi[oó]n|log ?in|inicia sesi[oó]n|ingresar)$/i,
        'Iniciar sesión',
        { opcional: true, ms: 2_500 },
      );
      if (!boton) await n.ir(this.urls.login);
    }
    await n.entrar({
      nombre: this.nombre,
      correo: d.correo,
      clave: d.clave,
      campoCorreo: CAMPO_CORREO,
      campoClave: CAMPO_CLAVE,
      campoCodigo: CAMPO_CODIGO,
      continuar: CONTINUAR,
      dentro,
      pedirCodigo: d.pedirCodigo,
    });
    await this.salirDelError(n);
    await this.pasarSelector(n);
  }

  /** ¿Disney+ muestra su página de error? */
  private async enError(n: Navegante): Promise<boolean> {
    if (/\/error\b/i.test(n.page.url())) return true;
    const t = await n.page
      .locator('body')
      .innerText({ timeout: 2_000 })
      .catch(() => '');
    return t.length < 600 && ERROR_DISNEY.test(t);
  }

  /** Si quedó en la página de error, vuelve al inicio (hasta dos veces). */
  private async salirDelError(n: Navegante): Promise<boolean> {
    for (let i = 0; i < 2 && (await this.enError(n)); i++) {
      await pausa(1_500, 3_000);
      await n.ir(this.urls.inicio);
    }
    return !(await this.enError(n));
  }

  /** Si quedó en «¿Quién está mirando?», elige un perfil sin PIN para poder seguir. */
  private async pasarSelector(n: Navegante) {
    if (!/select-profile|who-?s-?watching/i.test(n.page.url())) return;
    const tarjetas = n.page.locator(TARJETAS);
    const total = Math.min(await tarjetas.count().catch(() => 0), 12);
    let elegida = tarjetas.first();
    for (let i = 0; i < total; i++) {
      const t = tarjetas.nth(i);
      const nombre = `${(await t.getAttribute('aria-label').catch(() => '')) ?? ''} ${await t
        .innerText({ timeout: 500 })
        .catch(() => '')}`;
      const candado = await t
        .locator('[data-testid*="lock" i], [aria-label*="lock" i], [class*="lock" i]')
        .count()
        .catch(() => 0);
      if (!candado && !/bloquead|locked|\bpin\b/i.test(nombre)) {
        elegida = t;
        break;
      }
    }
    if (await visible(elegida, 3_000)) {
      await n.clic(elegida);
      await n.calmar();
      await pausa(1_000, 2_000);
    }
    // Si igual pidió un PIN, se vuelve al inicio: los menús de la cuenta no lo necesitan.
    if (await n.campo(CAMPO_PIN, 1_200)) await n.ir(this.urls.inicio);
  }

  /** Abre el menú del perfil (arriba a la derecha) y elige la opción. */
  private async porMenu(n: Navegante, opcion: RegExp): Promise<boolean> {
    // Si la opción ya está a la vista (menú abierto o página con enlaces), se usa.
    const directa = await n.boton(opcion, 800);
    if (directa) {
      await n.clic(directa);
      await n.calmar();
      await pausa(1_000, 2_000);
      return true;
    }
    const menu = n.page.locator(MENU_PERFIL);
    if (!(await visible(menu, 4_000))) return false;
    const boton = menu.first();
    await boton.hover().catch(() => undefined);
    await pausa(500, 1_000);
    if (!(await n.boton(opcion, 1_200))) {
      await n.clic(boton);
      await pausa(600, 1_200);
    }
    return n.pulsar(opcion, '', { opcional: true, ms: 3_000 });
  }

  /**
   * Llega a una página de la cuenta navegando con los menús, como lo haría una persona.
   * Si el menú no aparece, prueba la dirección directa; si Disney+ da error, pide a la
   * persona que llegue ella desde el cuadro.
   */
  private async navegar(
    n: Navegante,
    d: DatosCuenta,
    o: { opcion: RegExp; url: string; ruta: RegExp; que: string },
  ) {
    const llego = async () => o.ruta.test(n.page.url()) && !(await this.enError(n));
    if (await llego()) return;
    await n.ir(this.urls.inicio);
    await this.salirDelError(n);
    if (!(await dentro(n.page))) await this.entrar(n, d);
    await this.pasarSelector(n);
    await n.resolverCaptcha(this.nombre);
    await this.porMenu(n, o.opcion);
    if (await llego()) return;
    await n.ir(o.url);
    if (!(await dentro(n.page)) && !(await this.enError(n))) {
      await this.entrar(n, d);
      await n.ir(o.url);
    }
    await n.resolverCaptcha(this.nombre);
    if (await llego()) return;
    await n.ayuda(
      `Disney+ no dejó llegar a «${o.que}» (mostró un error o cambió su menú). Llega tú desde el cuadro: menú del perfil arriba a la derecha → «${o.que}», y pulsa «Listo».`,
      llego,
    );
  }

  private irACuenta(n: Navegante, d: DatosCuenta) {
    return this.navegar(n, d, {
      opcion: /^(cuenta|account|mi cuenta|my account)$/i,
      url: this.urls.cuenta,
      ruta: /\/account(\/|$|\?)/i,
      que: 'Cuenta',
    });
  }

  private irAEditarPerfiles(n: Navegante, d: DatosCuenta) {
    return this.navegar(n, d, {
      opcion: /^(editar perfiles|edit profiles|administrar perfiles|manage profiles)$/i,
      url: this.urls.editarPerfiles,
      ruta: /edit-profiles?|manage-profiles?/i,
      que: 'Editar perfiles',
    });
  }

  /** Va a la página (por los menús si es de la cuenta o de los perfiles). */
  private async irAdentro(n: Navegante, d: DatosCuenta, url: string) {
    if (url === this.urls.cuenta) return this.irACuenta(n, d);
    if (url === this.urls.editarPerfiles) return this.irAEditarPerfiles(n, d);
    await n.ir(url);
    if (!(await this.salirDelError(n)) || !(await dentro(n.page))) {
      await this.entrar(n, d);
      await n.ir(url);
    }
    await n.resolverCaptcha(this.nombre);
  }

  /** Texto de la página, salvo que sea la de error. */
  private async textoUtil(n: Navegante): Promise<string> {
    return (await this.enError(n)) ? '' : n.texto();
  }

  /**
   * Abre cada entrada de la suscripción que muestra la cuenta (plan, facturación,
   * detalles) y junta lo que dice cada una. Vuelve a la cuenta después de cada una.
   */
  private async recorrerSuscripcion(n: Navegante, d: DatosCuenta): Promise<string> {
    const vistos = new Set<string>();
    let texto = '';
    for (let vuelta = 0; vuelta < 4; vuelta++) {
      const candidatos = n.page
        .getByRole('link', { name: ENTRADA_SUSCRIPCION })
        .or(n.page.getByRole('button', { name: ENTRADA_SUSCRIPCION }));
      const total = Math.min(await candidatos.count().catch(() => 0), 10);
      let abierto = false;
      for (let i = 0; i < total; i++) {
        const c = candidatos.nth(i);
        if (!(await c.isVisible().catch(() => false))) continue;
        // El logo y el menú de arriba no son parte de la suscripción.
        if (await c.evaluate((el) => !!el.closest('header, nav')).catch(() => true)) continue;
        const nombre = ((await c.innerText({ timeout: 500 }).catch(() => '')) || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);
        // Nada que cambie la cuenta: solo se abren entradas para leer.
        if (
          !nombre ||
          vistos.has(nombre) ||
          /cancelar|cancel|cambiar (de )?plan|change plan|mejorar|upgrade|contrase|password|cerrar sesi|log ?out|correo|email|eliminar|delete/i.test(
            nombre,
          )
        )
          continue;
        vistos.add(nombre);
        const antes = n.page.url();
        await n.clic(c);
        await n.calmar();
        await pausa(1_000, 2_000);
        texto += `\n${await this.textoUtil(n)}`;
        // De vuelta a la cuenta para la siguiente entrada.
        if (n.page.url() !== antes) {
          await n.page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
          await n.calmar();
          await pausa(800, 1_600);
        } else {
          await n.page.keyboard.press('Escape').catch(() => undefined);
        }
        if (!/\/account(\/|$|\?)/i.test(n.page.url()) || (await this.enError(n))) {
          await this.irACuenta(n, d);
        }
        abierto = true;
        break;
      }
      if (!abierto) break;
    }
    return texto;
  }

  async leer(n: Navegante, d: DatosCuenta) {
    await this.irACuenta(n, d);
    let textoCuenta = await this.textoUtil(n);
    let vista = await n.diagnostico('cuenta').catch(() => null);
    textoCuenta += await this.recorrerSuscripcion(n, d);
    let l = leerCuenta('disney', textoCuenta);
    if (l.situacion === 'desconocida' || (l.situacion === 'al_dia' && !l.vencimiento)) {
      // No apareció: que la persona abra la suscripción en el cuadro y el robot la lee.
      await n.ayuda(
        'No encontré el estado o la próxima fecha de pago de la suscripción. Abre tú en el cuadro la suscripción de Disney+ (donde salen el plan y la próxima facturación) y pulsa «Listo».',
      );
      await n.calmar();
      textoCuenta += `\n${await this.textoUtil(n)}`;
      l = leerCuenta('disney', textoCuenta);
      vista = await n.diagnostico('suscripcion').catch(() => vista);
    }
    const perfiles = await this.perfiles(n, d).catch(() => null);
    return { textoCuenta, perfiles, dispositivos: null, vista };
  }

  async perfiles(n: Navegante, d: DatosCuenta): Promise<PerfilWeb[]> {
    await this.irAEditarPerfiles(n, d);
    let lista = await leerTarjetasPerfiles(n.page, TARJETAS);
    if (!lista.length) {
      // «¿Quién está mirando?» muestra los mismos perfiles en el mismo orden.
      await n.ir(this.urls.inicio);
      if (!/select-profile/i.test(n.page.url())) {
        await this.porMenu(n, /^(cambiar (de )?perfil|switch profiles?|perfiles|profiles)$/i);
      }
      if (!/select-profile/i.test(n.page.url())) await this.irAdentro(n, d, this.urls.perfiles);
      lista = await leerTarjetasPerfiles(n.page, TARJETAS);
    }
    if (!lista.length) {
      throw await n.error(
        'LECTURA',
        'No se pudieron leer los perfiles de Disney+.',
        'sin_perfiles',
      );
    }
    return lista;
  }

  /** Abre la edición de un perfil por su nombre. */
  private async abrirPerfil(n: Navegante, d: DatosCuenta, nombre: string) {
    await this.irAdentro(n, d, this.urls.editarPerfiles);
    const tarjeta = n.page.locator(TARJETAS).filter({ hasText: nombreExacto(nombre) });
    const porNombre = (await visible(tarjeta, 2_000))
      ? tarjeta.first()
      : await n.boton(nombreExacto(nombre), 2_000);
    if (porNombre) {
      await n.clic(porNombre);
      await n.calmar();
      await pausa(1_000, 2_000);
    } else {
      await n.ayuda(`No encontré el perfil «${nombre}». Ábrelo tú para editarlo y pulsa «Listo».`);
    }
  }

  /** Si Disney pide la clave de la cuenta para seguir, la escribe. */
  private async claveSiPide(n: Navegante, d: DatosCuenta) {
    const c = await n.campo(CAMPO_CLAVE, 2_500);
    if (!c) return;
    await n.teclear(c, d.clave);
    await pausa(500, 1_200);
    await n.pulsar(CONTINUAR, 'Continuar', { opcional: true, ms: 2_000 });
  }

  /** Si Disney manda un código al correo para confirmar, lo busca y lo escribe. */
  private async codigoSiPide(n: Navegante, d: DatosCuenta, desde: Date) {
    const c = await n.campo(CAMPO_CODIGO, 3_000);
    if (!c) return;
    const codigo = await n.esperarCodigo(d.pedirCodigo, desde);
    if (!codigo) {
      await n.ayuda(
        'Disney+ pide un código y no llegó a los buzones. Escríbelo tú en el cuadro y pulsa «Listo».',
        async () => !(await n.campo(CAMPO_CODIGO, 200)),
      );
      return;
    }
    await n.teclear(c, codigo);
    await pausa(500, 1_200);
    await n.pulsar(CONTINUAR, 'Continuar', { opcional: true, ms: 2_000 });
  }

  async cambiarClave(n: Navegante, d: DatosCuenta, nueva: string) {
    await this.irAdentro(n, d, this.urls.cuenta);
    const desde = new Date(Date.now() - 30_000);
    await n.pulsar(
      /(cambiar|editar|edit|change)\s+(la\s+|tu\s+|your\s+)?(contrase[nñ]a|password)/i,
      'Cambiar contraseña',
    );
    await this.codigoSiPide(n, d, desde);
    const campos = n.page.locator(CAMPO_CLAVE);
    if (!(await visible(campos, 8_000))) {
      await n.ayuda(
        'No apareció el campo de la contraseña nueva. Llega tú hasta él y pulsa «Listo» (el robot la escribe).',
        async () => visible(n.page.locator(CAMPO_CLAVE), 200),
      );
    }
    const total = await campos.count().catch(() => 1);
    // Si hay dos campos (nueva y repetir) se llenan los dos.
    for (let i = 0; i < Math.min(total, 2); i++) await n.teclear(campos.nth(i), nueva);
    await pausa(600, 1_400);
    await n.pulsar(GUARDAR, 'Guardar');
    await this.codigoSiPide(n, d, desde);
    await n.calmar();
    if (
      (await visible(n.page.locator(CAMPO_CLAVE), 1_500)) &&
      !(await n.hayTexto(/(cambiad|actualizad|guardad|changed|updated|saved)/))
    ) {
      await n.ayuda(
        'No vi la confirmación del cambio de contraseña. Revisa en el cuadro: si se cambió, pulsa «Listo»; si no, «Cancelar».',
      );
    }
  }

  async cerrarSesiones(n: Navegante, d: DatosCuenta) {
    await this.irAdentro(n, d, this.urls.cuenta);
    await n.pulsar(
      /cerrar sesi[oó]n en todos los dispositivos|log ?out of all devices|salir de todos los dispositivos/i,
      'Cerrar sesión en todos los dispositivos',
    );
    await this.claveSiPide(n, d);
    await n.pulsar(
      /^(cerrar sesi[oó]n|log ?out|salir|confirmar|continuar|continue)$/i,
      'Cerrar sesión',
      {
        opcional: true,
        ms: 3_000,
      },
    );
    await n.calmar();
  }

  async crearPerfil(n: Navegante, d: DatosCuenta, nombre: string) {
    await this.irAdentro(n, d, this.urls.editarPerfiles);
    await n.pulsar(
      /(agregar|a[nñ]adir|add)\s+(un\s+)?(nuevo\s+)?perfil|add profile/i,
      'Agregar perfil',
    );
    // Algunas veces primero se elige el avatar.
    if (!(await n.campo(CAMPO_NOMBRE, 3_000))) {
      const avatar = n.page
        .locator('main button img, main [role="button"] img, main a img')
        .first();
      if (await visible(avatar, 3_000)) {
        await n.clic(avatar);
        await n.calmar();
      }
    }
    const campo = await n.campo(CAMPO_NOMBRE, 5_000);
    if (!campo) {
      await n.ayuda(
        'No encontré dónde escribir el nombre del perfil nuevo. Llega tú hasta ese campo y pulsa «Listo».',
        async () => !!(await n.campo(CAMPO_NOMBRE, 200)),
      );
    }
    const c = (await n.campo(CAMPO_NOMBRE, 2_000))!;
    await n.teclear(c, nombre);
    await pausa(500, 1_200);
    await n.pulsar(GUARDAR, 'Guardar');
    // Disney a veces pide más datos (fecha de nacimiento, clasificación).
    if (await n.campo(CAMPO_NOMBRE, 1_500)) {
      await n.ayuda(
        'Disney+ pide más datos para el perfil nuevo. Complétalos en el cuadro y pulsa «Listo».',
      );
    }
  }

  async editarPerfil(n: Navegante, d: DatosCuenta, actual: string, nuevo: string) {
    await this.abrirPerfil(n, d, actual);
    const campo = await n.campo(CAMPO_NOMBRE, 5_000);
    if (!campo) {
      await n.ayuda(
        'No encontré el campo del nombre del perfil. Llega tú hasta él y pulsa «Listo».',
        async () => !!(await n.campo(CAMPO_NOMBRE, 200)),
      );
    }
    await n.teclear((await n.campo(CAMPO_NOMBRE, 2_000))!, nuevo);
    await pausa(500, 1_200);
    await n.pulsar(GUARDAR, 'Guardar');
  }

  async borrarPerfil(n: Navegante, d: DatosCuenta, nombre: string) {
    await this.abrirPerfil(n, d, nombre);
    await n.pulsar(
      /(eliminar|borrar|delete|remove)\s+(este\s+)?perfil|delete profile/i,
      'Eliminar perfil',
    );
    const dialogo = n.page.getByRole('dialog');
    const enDialogo = (await visible(dialogo, 2_000)) ? dialogo.first() : undefined;
    await n.pulsar(
      /^(eliminar|borrar|delete|remove|s[ií],? eliminar|confirmar|confirm)$/i,
      'Confirmar eliminar',
      {
        ...(enDialogo ? { dentroDe: enDialogo } : {}),
        opcional: true,
        ms: 3_000,
      },
    );
  }

  /** Entra a la parte del PIN del perfil (pide la clave de la cuenta). */
  private async abrirPin(n: Navegante, d: DatosCuenta, nombre: string) {
    await this.abrirPerfil(n, d, nombre);
    await n.pulsar(
      /pin (del|de) perfil|profile pin|^pin$|bloqueo|limitar el acceso/i,
      'PIN del perfil',
    );
    await this.claveSiPide(n, d);
  }

  /** Casilla «Limitar el acceso a este perfil con un PIN». */
  private casillaPin(n: Navegante) {
    return n.page
      .getByRole('checkbox', { name: /limitar|restrict|pin|bloque/i })
      .or(n.page.getByRole('switch', { name: /limitar|restrict|pin|bloque/i }));
  }

  async ponerPin(n: Navegante, d: DatosCuenta, nombre: string, pin: string) {
    await this.abrirPin(n, d, nombre);
    const casilla = this.casillaPin(n);
    if (await visible(casilla, 2_000)) {
      if (
        !(await casilla
          .first()
          .isChecked()
          .catch(() => true))
      )
        await n.clic(casilla.first());
    }
    const campo = await n.campo(CAMPO_PIN, 5_000);
    if (!campo) {
      await n.ayuda(
        'No encontré dónde escribir el PIN. Llega tú hasta ese campo y pulsa «Listo» (el robot lo escribe).',
        async () => !!(await n.campo(CAMPO_PIN, 200)),
      );
    }
    // Uno o cuatro casilleros: al teclear, el foco pasa al siguiente.
    const c = (await n.campo(CAMPO_PIN, 2_000))!;
    await n.clic(c);
    await c.fill('').catch(() => undefined);
    for (const digito of pin) {
      await n.page.keyboard.type(digito, { delay: 120 });
      await pausa(120, 300);
    }
    await pausa(500, 1_200);
    await n.pulsar(GUARDAR, 'Guardar');
  }

  async quitarPin(n: Navegante, d: DatosCuenta, nombre: string) {
    await this.abrirPin(n, d, nombre);
    const casilla = this.casillaPin(n);
    if (await visible(casilla, 3_000)) {
      if (
        await casilla
          .first()
          .isChecked()
          .catch(() => false)
      )
        await n.clic(casilla.first());
    } else {
      const quitar = await n.pulsar(
        /(quitar|eliminar|borrar|desactivar|remove|turn off|delete)\s+(el\s+)?pin/i,
        'Quitar PIN',
        {
          opcional: true,
          ms: 3_000,
        },
      );
      if (!quitar) {
        await n.ayuda('No encontré cómo quitar el PIN. Quítalo tú en el cuadro y pulsa «Listo».');
        return;
      }
    }
    await pausa(500, 1_200);
    await n.pulsar(GUARDAR, 'Guardar', { opcional: true, ms: 3_000 });
  }
}
