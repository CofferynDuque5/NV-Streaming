import type { PerfilWeb } from '@nv/shared';
import type { Page } from 'playwright-core';
import { type AdaptadorPlataforma, type DatosCuenta, nombreExacto } from './adaptador.js';
import { elegirPerfil, leerTarjetasPerfiles, type Navegante, pausa, visible } from './navegante.js';

/** Direcciones de Prime Video (en las pruebas, las de un sitio falso). */
export interface UrlsPrime {
  inicio: string;
  ajustes: string;
  dispositivos: string;
  perfiles: string;
  /** Membresía de Amazon (fecha de renovación), si la cuenta es de amazon.com. */
  membresia: string;
}

export const URLS_PRIME: UrlsPrime = {
  inicio: 'https://www.primevideo.com/',
  ajustes: 'https://www.primevideo.com/settings',
  dispositivos: 'https://www.primevideo.com/settings/devices',
  perfiles: 'https://www.primevideo.com/profiles',
  membresia: 'https://www.amazon.com/mc',
};

const CAMPO_CORREO = '#ap_email, input[name="email"], input[type="email"]';
/** Solo la clave de inicio de sesión (no los campos de clave nueva). */
const CAMPO_CLAVE =
  '#ap_password, input[name="password"]:not([name*="New"]), input[type="password"]:not([name*="New" i]):not([id*="new" i])';
const CAMPO_CODIGO = [
  '#auth-mfa-otpcode',
  'input[name="otpCode"]',
  'input[name="code"]',
  '#cvf-input-code',
  'input[autocomplete="one-time-code"]',
].join(', ');
const CLAVE_NUEVA =
  '#ap_password_new, input[name="passwordNew"], input[id*="new" i][type="password"]';
const CLAVE_REPETIR =
  '#ap_password_new_check, input[name="passwordNewCheck"], input[id*="check" i][type="password"]';
const CAMPO_NOMBRE =
  'input[name*="name" i], input[id*="name" i], input[aria-label*="nombre" i], input[aria-label*="name" i], input[placeholder*="nombre" i], input[type="text"]';
const CAMPO_PIN =
  'input[name*="pin" i], input[id*="pin" i], input[maxlength="5"], input[maxlength="4"], input[inputmode="numeric"], input[type="tel"]';
const TARJETAS =
  '[data-testid*="profile" i] a, [data-testid*="profile" i] button, a[href*="profile" i], button[aria-label*="perfil" i], button[aria-label*="profile" i], main li a, main li button';

const CONTINUAR =
  /^(continuar|continue|siguiente|next|iniciar sesi[oó]n|sign[- ]?in|verificar|verify|enviar|submit|enviar c[oó]digo|send code|enviar otp|send otp)$/i;
const GUARDAR =
  /^(guardar( cambios)?|save( changes)?|listo|done|confirmar|confirm|continuar|continue|crear|create)$/i;

async function dentro(page: Page): Promise<boolean> {
  let host = '';
  let ruta = '';
  try {
    const u = new URL(page.url());
    host = u.hostname;
    ruta = u.pathname;
  } catch {
    return false;
  }
  if (/\/ap\/(signin|cvf|mfa|challenge)|\/auth-redirect|\/ax\/claim|\/signin/i.test(ruta))
    return false;
  if (!/primevideo\.com|amazon\./i.test(host) && !/^(localhost|127\.)/.test(host)) return false;
  const campos = page.locator(`${CAMPO_CORREO}, #ap_password, ${CAMPO_CODIGO}`);
  if (await visible(campos, 300)) return false;
  // La portada sin sesión muestra «Iniciar sesión» y no tiene «Ajustes» ni perfiles.
  const entrar = page.getByRole('link', { name: /^(iniciar sesi[oó]n|sign in)$/i });
  return !(await visible(entrar, 300));
}

/** Robot de Prime Video: entra con la clave de la web (y el código si lo pide). */
export class AdaptadorPrime implements AdaptadorPlataforma {
  readonly plataforma = 'prime' as const;
  readonly nombre = 'Prime Video';

  constructor(readonly urls: UrlsPrime = URLS_PRIME) {}

  private opciones(d: DatosCuenta) {
    return {
      nombre: this.nombre,
      correo: d.correo,
      clave: d.clave,
      campoCorreo: CAMPO_CORREO,
      campoClave: CAMPO_CLAVE,
      campoCodigo: CAMPO_CODIGO,
      continuar: CONTINUAR,
      dentro,
      pedirCodigo: d.pedirCodigo,
      enviarCodigo: /^(enviar (c[oó]digo|otp)|send (code|otp)|enviar)$/i,
      recordar: 'input[name="rememberMe"]',
    };
  }

  async entrar(n: Navegante, d: DatosCuenta) {
    await n.ir(this.urls.ajustes);
    if (await dentro(n.page)) return;
    if (!(await n.campo(`${CAMPO_CORREO}, ${CAMPO_CLAVE}, ${CAMPO_CODIGO}`, 2_500))) {
      await n.pulsar(/^(iniciar sesi[oó]n|sign in|inicia sesi[oó]n)$/i, 'Iniciar sesión', {
        opcional: true,
        ms: 3_000,
      });
    }
    await n.entrar(this.opciones(d));
  }

  private async irAdentro(n: Navegante, d: DatosCuenta, url: string) {
    await n.ir(url);
    if (!(await dentro(n.page))) {
      if (!(await n.campo(`${CAMPO_CORREO}, ${CAMPO_CLAVE}, ${CAMPO_CODIGO}`, 1_500))) {
        await this.entrar(n, d);
        await n.ir(url);
      } else {
        await n.entrar(this.opciones(d));
      }
    }
    await n.resolverCaptcha(this.nombre);
  }

  /** Quién está viendo: elige el primero si la página lo pide para seguir. */
  private async pasarSelector(n: Navegante, d: DatosCuenta) {
    if (!(await n.hayTexto(/quien esta viendo|who.?s watching/))) return;
    await elegirPerfil(n, {
      tarjetas: TARJETAS,
      campoPin: CAMPO_PIN,
      plataforma: this.nombre,
      pinDe: d.pinDe,
    });
  }

  async leer(n: Navegante, d: DatosCuenta) {
    await this.irAdentro(n, d, this.urls.ajustes);
    await this.pasarSelector(n, d);
    let textoCuenta = await n.texto();
    if (
      await n.pulsar(
        /^(tu cuenta|your account|cuenta|account|membres[ií]a|membership)$/i,
        'Tu cuenta',
        { opcional: true, ms: 1_500 },
      )
    ) {
      textoCuenta += `\n${await n.texto()}`;
    }
    // La fecha de renovación de Prime (amazon.com) está en la página de la membresía.
    if (!/\b20\d\d\b/.test(textoCuenta) && /amazon/i.test(textoCuenta)) {
      await n.ir(this.urls.membresia);
      if (await dentro(n.page)) textoCuenta += `\n${await n.texto()}`;
    }
    const dispositivos = await this.contarDispositivos(n, d).catch(() => null);
    const perfiles = await this.perfiles(n, d).catch(() => null);
    return { textoCuenta, perfiles, dispositivos };
  }

  private botonesAnular(n: Navegante) {
    return n.page
      .getByRole('button', {
        name: /anular (el )?registro|cancelar (el )?registro|deregister|quitar dispositivo|remove device/i,
      })
      .or(
        n.page.getByRole('link', {
          name: /anular (el )?registro|cancelar (el )?registro|deregister/i,
        }),
      );
  }

  private async contarDispositivos(n: Navegante, d: DatosCuenta): Promise<number | null> {
    await this.irAdentro(n, d, this.urls.dispositivos);
    await pausa(800, 1_500);
    const total = await this.botonesAnular(n)
      .count()
      .catch(() => 0);
    return total;
  }

  async perfiles(n: Navegante, d: DatosCuenta): Promise<PerfilWeb[]> {
    await this.irAdentro(n, d, this.urls.perfiles);
    const lista = await leerTarjetasPerfiles(n.page, TARJETAS);
    if (!lista.length) {
      throw await n.error(
        'LECTURA',
        'No se pudieron leer los perfiles de Prime Video.',
        'sin_perfiles',
      );
    }
    return lista;
  }

  /** Modo edición de perfiles y abre el perfil con ese nombre. */
  private async abrirPerfil(n: Navegante, d: DatosCuenta, nombre: string) {
    await this.irAdentro(n, d, this.urls.perfiles);
    await n.pulsar(
      /(editar|administrar|edit|manage)\s+(los\s+)?perfil(es)?|edit profiles?|manage profiles?/i,
      'Editar perfiles',
      {
        opcional: true,
        ms: 2_500,
      },
    );
    const tarjeta = n.page.locator(TARJETAS).filter({ hasText: nombreExacto(nombre) });
    const b = (await visible(tarjeta, 2_000))
      ? tarjeta.first()
      : await n.boton(nombreExacto(nombre), 2_000);
    if (b) {
      await n.clic(b);
      await n.calmar();
      await pausa(1_000, 2_000);
    } else {
      await n.ayuda(`No encontré el perfil «${nombre}». Ábrelo tú para editarlo y pulsa «Listo».`);
    }
  }

  /** Si Amazon pide la clave o un código para confirmar, los escribe. */
  private async confirmarIdentidad(n: Navegante, d: DatosCuenta) {
    if (await n.campo(`${CAMPO_CORREO}, #ap_password, ${CAMPO_CODIGO}`, 2_000)) {
      await n.entrar({
        ...this.opciones(d),
        dentro: async (p) =>
          !(await visible(p.locator(`${CAMPO_CORREO}, #ap_password, ${CAMPO_CODIGO}`), 300)),
      });
    }
  }

  async cambiarClave(n: Navegante, d: DatosCuenta, nueva: string) {
    await this.irAdentro(n, d, this.urls.ajustes);
    await this.pasarSelector(n, d);
    await n.pulsar(/^(tu cuenta|your account|cuenta|account)$/i, 'Tu cuenta', {
      opcional: true,
      ms: 1_500,
    });
    const llego = await n.pulsar(
      /(cambiar|editar|edit|change).{0,20}(contrase[nñ]a|password)|editar en amazon|edit on amazon|inicio de sesi[oó]n y seguridad|login (&|and) security/i,
      'Cambiar contraseña',
      {
        opcional: true,
        ms: 3_000,
      },
    );
    if (!llego) {
      await n.ayuda(
        'No encontré dónde cambiar la contraseña. Llega tú hasta el formulario de contraseña nueva (Cuenta → Inicio de sesión y seguridad → Contraseña) y pulsa «Listo».',
        async () => visible(n.page.locator(CLAVE_NUEVA), 200),
      );
    }
    await this.confirmarIdentidad(n, d);
    if (!(await visible(n.page.locator(CLAVE_NUEVA), 4_000))) {
      // Página «Inicio de sesión y seguridad»: botón Editar de la contraseña.
      await n.pulsar(/^(editar|edit)$/i, 'Editar contraseña', { opcional: true, ms: 2_000 });
      await this.confirmarIdentidad(n, d);
    }
    if (!(await visible(n.page.locator(CLAVE_NUEVA), 6_000))) {
      await n.ayuda(
        'No apareció el formulario de contraseña nueva. Llega tú hasta él y pulsa «Listo» (el robot la escribe).',
        async () => visible(n.page.locator(CLAVE_NUEVA), 200),
      );
    }
    const actual = n.page.locator('#ap_password, input[name="password"]');
    if (await visible(actual, 500)) await n.teclear(actual.first(), d.clave);
    await n.teclear(n.page.locator(CLAVE_NUEVA).first(), nueva);
    const repetir = n.page.locator(CLAVE_REPETIR);
    if (await visible(repetir, 500)) await n.teclear(repetir.first(), nueva);
    await pausa(600, 1_400);
    await n.pulsar(GUARDAR, 'Guardar cambios');
    await this.confirmarIdentidad(n, d);
    await n.calmar();
    if (
      (await visible(n.page.locator(CLAVE_NUEVA), 1_500)) ||
      !(await n.hayTexto(/(cambiad|actualizad|guardad|changed|updated|saved|exito|success)/))
    ) {
      await n.ayuda(
        'No vi la confirmación del cambio de contraseña. Revisa en el cuadro: si se cambió, pulsa «Listo»; si no, «Cancelar».',
      );
    }
  }

  async cerrarSesiones(n: Navegante, d: DatosCuenta) {
    await this.irAdentro(n, d, this.urls.dispositivos);
    for (let i = 0; i < 40; i++) {
      const b = this.botonesAnular(n);
      if (!(await visible(b, 2_000))) break;
      await n.clic(b.first());
      await n.calmar(4_000);
      await pausa(600, 1_300);
      const dialogo = n.page.getByRole('dialog');
      const enDialogo = (await visible(dialogo, 1_500)) ? dialogo.first() : undefined;
      await n.pulsar(
        /^(anular (el )?registro|cancelar (el )?registro|deregister|confirmar|confirm|s[ií]|yes|quitar|remove)$/i,
        'Confirmar',
        {
          ...(enDialogo ? { dentroDe: enDialogo } : {}),
          opcional: true,
          ms: 2_000,
        },
      );
      await this.confirmarIdentidad(n, d);
      await pausa(1_000, 2_000);
      if (!/settings\/devices/i.test(n.page.url())) await n.ir(this.urls.dispositivos);
    }
    if (await visible(this.botonesAnular(n), 1_000)) {
      await n.ayuda('Quedan dispositivos registrados. Quítalos tú en el cuadro y pulsa «Listo».');
    }
  }

  async crearPerfil(n: Navegante, d: DatosCuenta, nombre: string) {
    await this.irAdentro(n, d, this.urls.perfiles);
    await n.pulsar(
      /(nuevo|agregar|a[nñ]adir|crear|add|new|create)\s*(un\s+)?(nuevo\s+)?(perfil|profile)?$/i,
      'Agregar perfil',
    );
    const campo = await n.campo(CAMPO_NOMBRE, 5_000);
    if (!campo) {
      await n.ayuda(
        'No encontré dónde escribir el nombre del perfil nuevo. Llega tú hasta ese campo y pulsa «Listo».',
        async () => !!(await n.campo(CAMPO_NOMBRE, 200)),
      );
    }
    await n.teclear((await n.campo(CAMPO_NOMBRE, 2_000))!, nombre);
    await pausa(500, 1_200);
    await n.pulsar(GUARDAR, 'Guardar');
  }

  async editarPerfil(n: Navegante, d: DatosCuenta, actual: string, nuevo: string) {
    await this.abrirPerfil(n, d, actual);
    if (!(await n.campo(CAMPO_NOMBRE, 5_000))) {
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
      /(eliminar|borrar|delete|remove)\s+(este\s+)?(perfil|profile)/i,
      'Eliminar perfil',
    );
    const dialogo = n.page.getByRole('dialog');
    const enDialogo = (await visible(dialogo, 2_000)) ? dialogo.first() : undefined;
    await n.pulsar(
      /^(eliminar|borrar|delete|remove|s[ií],? eliminar|confirmar|confirm|eliminar perfil|delete profile)$/i,
      'Confirmar eliminar',
      {
        ...(enDialogo ? { dentroDe: enDialogo } : {}),
        opcional: true,
        ms: 3_000,
      },
    );
  }

  private async abrirPin(n: Navegante, d: DatosCuenta, nombre: string) {
    await this.abrirPerfil(n, d, nombre);
    const ok = await n.pulsar(
      /pin|bloqueo (de|del) perfil|profile lock|bloquear perfil|lock profile/i,
      'PIN del perfil',
      {
        opcional: true,
        ms: 3_000,
      },
    );
    if (!ok) {
      await n.ayuda(
        'No encontré el PIN de este perfil. Llega tú hasta donde se pone el PIN y pulsa «Listo».',
      );
    }
    await this.confirmarIdentidad(n, d);
  }

  async ponerPin(n: Navegante, d: DatosCuenta, nombre: string, pin: string) {
    await this.abrirPin(n, d, nombre);
    const interruptor = n.page
      .getByRole('switch', { name: /pin|bloque|lock/i })
      .or(n.page.getByRole('checkbox', { name: /pin|bloque|lock/i }));
    if (await visible(interruptor, 1_500)) {
      if (
        !(await interruptor
          .first()
          .isChecked()
          .catch(() => true))
      )
        await n.clic(interruptor.first());
    }
    const campos = n.page.locator(CAMPO_PIN);
    if (!(await visible(campos, 5_000))) {
      await n.ayuda(
        'No encontré dónde escribir el PIN. Llega tú hasta ese campo y pulsa «Listo» (el robot lo escribe).',
        async () => visible(n.page.locator(CAMPO_PIN), 200),
      );
    }
    // PIN y, si lo pide, repetir PIN.
    const total = Math.min(await campos.count().catch(() => 1), 2);
    for (let i = 0; i < total; i++) {
      const c = campos.nth(i);
      if (!(await c.isVisible().catch(() => false))) continue;
      await n.clic(c);
      await c.fill('').catch(() => undefined);
      for (const digito of pin) {
        await n.page.keyboard.type(digito, { delay: 120 });
        await pausa(120, 300);
      }
      // Si son casilleros de un dígito, el primero ya llenó todos.
      if ((await c.getAttribute('maxlength').catch(() => null)) === '1') break;
    }
    await pausa(500, 1_200);
    await n.pulsar(GUARDAR, 'Guardar');
  }

  async quitarPin(n: Navegante, d: DatosCuenta, nombre: string) {
    await this.abrirPin(n, d, nombre);
    const interruptor = n.page
      .getByRole('switch', { name: /pin|bloque|lock/i })
      .or(n.page.getByRole('checkbox', { name: /pin|bloque|lock/i }));
    if (await visible(interruptor, 2_000)) {
      if (
        await interruptor
          .first()
          .isChecked()
          .catch(() => false)
      )
        await n.clic(interruptor.first());
    } else if (
      !(await n.pulsar(
        /(quitar|eliminar|borrar|desactivar|remove|turn off|delete)\s+(el\s+)?(pin|bloqueo)/i,
        'Quitar PIN',
        {
          opcional: true,
          ms: 3_000,
        },
      ))
    ) {
      await n.ayuda('No encontré cómo quitar el PIN. Quítalo tú en el cuadro y pulsa «Listo».');
      return;
    }
    await pausa(500, 1_200);
    await n.pulsar(GUARDAR, 'Guardar', { opcional: true, ms: 3_000 });
  }
}
