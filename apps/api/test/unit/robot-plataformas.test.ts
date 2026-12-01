import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RobotProveedor } from '../../src/codigos/robot-proveedor.js';
import type { Page } from 'playwright-core';
import type { AdaptadorPlataforma, DatosCuenta } from '../../src/robot/adaptador.js';
import { AyudaEnVivo } from '../../src/robot/ayuda-en-vivo.js';
import { AdaptadorDisney } from '../../src/robot/disney.js';
import { leerCuenta } from '../../src/robot/leer-plataformas.js';
import { ErrorCuenta, type Navegante, ritmoRobot } from '../../src/robot/navegante.js';
import { AdaptadorPrime } from '../../src/robot/prime.js';
import { type PedidoTrabajo, RobotPlataformas } from '../../src/robot/robot-plataformas.js';

const NAVEGADOR = [
  process.env['NAVEGADOR_PRUEBAS'],
  '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome',
].find((r) => r && existsSync(r));

const CODIGO = '615204';
const CLAVE = 'Clave-Disney-1';

const pagina = (cuerpo: string) =>
  `<!doctype html><html lang="es"><head><meta charset="utf-8"></head><body><main>${cuerpo}</main></body></html>`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function responder(res: ServerResponse) {
  return (codigo: number, cuerpo: string, extra: Record<string, string> = {}) => {
    res.writeHead(codigo, { 'content-type': 'text/html; charset=utf-8', ...extra });
    res.end(cuerpo);
  };
}
const conSesion = (req: IncomingMessage) => /sesion=ok/.test(req.headers.cookie ?? '');

/** Sitio parecido a Disney+: correo, clave, código al correo, cuenta y perfiles. */
function disneyFalso() {
  const estado = {
    captcha: false,
    pideCodigo: true,
    /** Como el Disney+ real: abrir una página interna sin venir del sitio da error. */
    errorDirecto: true,
    suscripcionAbierta: 0,
    /** Al entrar muestra «¿Quién está mirando?» y todos los perfiles tienen PIN. */
    todosConPin: false,
    /** Nombre de la opción «Cuenta» en el menú del perfil (para probar lo aprendido). */
    opcionCuenta: 'Cuenta',
    pinUsado: '',
    cancelada: false,
    codigosPedidos: 0,
    clave: CLAVE,
    cerradas: 0,
    perfiles: [
      { nombre: 'Ana', pin: null as string | null },
      { nombre: 'Luis', pin: '9999' as string | null },
    ],
  };
  const servidor = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const q = (k: string) => url.searchParams.get(k) ?? '';
    const html = responder(res);
    const ruta = url.pathname.replace(/^\/es-419/, '');
    const perfil = () => estado.perfiles.find((p) => p.nombre === q('n'));
    const adentro = [
      '/home',
      '/account',
      '/account/subscription',
      '/select-profile',
      '/edit-profiles',
      '/edit-profile',
      '/add-profile',
      '/pin',
      '/cambiar',
      '/cerrar-todo',
    ];
    if (adentro.includes(ruta) && !conSesion(req))
      return html(302, '', { location: '/es-419/login' });
    if (
      estado.errorDirecto &&
      ['/account', '/account/subscription', '/edit-profiles'].includes(ruta) &&
      !req.headers.referer
    )
      return html(302, '', { location: '/es-419/error' });
    const elegir = estado.perfiles
      .map(
        (p) =>
          `<a data-testid="profile-avatar" aria-label="${esc(p.nombre)}${p.pin ? ', bloqueado' : ''}" href="${p.pin ? `/es-419/pin-perfil?n=${encodeURIComponent(p.nombre)}` : '/es-419/home'}">${esc(p.nombre)}</a>`,
      )
      .join('');
    const tarjetas = estado.perfiles
      .map(
        (p) =>
          `<a data-testid="profile-avatar" aria-label="${esc(p.nombre)}${p.pin ? ', bloqueado' : ''}" href="/es-419/edit-profile?n=${encodeURIComponent(p.nombre)}">${esc(p.nombre)}</a>`,
      )
      .join('');
    switch (ruta) {
      case '/ip':
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ip: '127.0.0.1', country: 'CO' }));
      case '/':
      case '':
        if (conSesion(req))
          return html(302, '', {
            location: estado.todosConPin ? '/es-419/select-profile' : '/es-419/home',
          });
        return html(200, pagina('<h1>Bienvenido</h1><a href="/es-419/login">Iniciar sesión</a>'));
      case '/pin-perfil':
        return html(
          200,
          pagina(
            `<p>Ingresa el PIN de tu perfil</p><form action="/es-419/pin-perfil-2"><input type="hidden" name="n" value="${esc(q('n'))}"><input data-testid="pin-input" name="pin" inputmode="numeric" maxlength="4"><button>Continuar</button></form>`,
          ),
        );
      case '/pin-perfil-2': {
        const p = perfil();
        if (!p || p.pin !== q('pin'))
          return html(302, '', { location: `/es-419/pin-perfil?n=${encodeURIComponent(q('n'))}` });
        estado.pinUsado = `${p.nombre}:${q('pin')}`;
        return html(302, '', { location: '/es-419/home' });
      }
      case '/error':
        return html(
          200,
          pagina(
            '<p>Sorry, something went wrong. Please try again later.</p><a href="/es-419/home">DISNEY+ HOME</a>',
          ),
        );
      case '/home':
        return html(
          200,
          `<!doctype html><html lang="es"><head><meta charset="utf-8"></head><body><header><a href="/es-419/home">Disney+</a>
          <button aria-haspopup="menu" aria-label="Perfil" onclick="document.getElementById('menu').hidden=false">A</button>
          <div id="menu" role="menu" hidden><a role="menuitem" href="/es-419/edit-profiles">Editar perfiles</a><a role="menuitem" href="/es-419/account">${esc(estado.opcionCuenta)}</a></div>
          </header><main><h1>Inicio</h1><p>Películas y series</p></main></body></html>`,
        );
      case '/login':
        if (estado.captcha) {
          return html(
            200,
            pagina(
              '<p>Confirma que no eres un robot</p><button id="verificar" style="margin:40px;padding:20px" onclick="location.href=\'/resuelto\'">Verificar</button>',
            ),
          );
        }
        return html(
          200,
          pagina(
            '<h1>Ingresa tu correo</h1><form action="/es-419/clave"><input type="email" name="email"><button>Continuar</button></form>',
          ),
        );
      case '/resuelto':
        estado.captcha = false;
        return html(302, '', { location: '/es-419/login' });
      case '/clave':
        return html(
          200,
          pagina(
            '<h1>Ingresa tu contraseña</h1><form action="/es-419/entrar"><input type="password" name="password"><button>Iniciar sesión</button></form>',
          ),
        );
      case '/entrar':
        if (q('password') !== estado.clave) {
          return html(
            200,
            pagina(
              '<p role="alert">La contraseña es incorrecta.</p><form action="/es-419/entrar"><input type="password" name="password"><button>Iniciar sesión</button></form>',
            ),
          );
        }
        if (estado.pideCodigo) {
          estado.codigosPedidos++;
          return html(
            200,
            pagina(
              '<p>Te enviamos un código de 6 dígitos</p><form action="/es-419/otp"><input autocomplete="one-time-code" name="codigo"><button>Continuar</button></form>',
            ),
          );
        }
        return html(302, '', {
          location: '/es-419/select-profile',
          'set-cookie': 'sesion=ok; Path=/',
        });
      case '/otp':
        if (q('codigo') !== CODIGO) return html(200, pagina('Código incorrecto'));
        return html(302, '', {
          location: '/es-419/select-profile',
          'set-cookie': 'sesion=ok; Path=/',
        });
      case '/select-profile':
        return html(200, pagina(`<h1>¿Quién está mirando?</h1>${elegir}`));
      case '/account':
        return html(
          200,
          `<!doctype html><html lang="es"><head><meta charset="utf-8"></head><body><header><a href="/es-419/home">Disney+</a></header><main>
          <h1>Cuenta</h1><p>cuenta1@serviciosnat.com</p><a href="/es-419/cambiar">Cambiar contraseña</a>
          <h2>Suscripción</h2><a href="/es-419/account/subscription">Disney+ Premium</a>
          <a href="/es-419/cerrar-todo">Cerrar sesión en todos los dispositivos</a></main></body></html>`,
        );
      case '/account/subscription':
        estado.suscripcionAbierta++;
        return html(
          200,
          pagina(
            '<h1>Disney+ Premium (mensual)</h1><p>Próxima fecha de facturación: 5 de diciembre de 2026</p><a href="/es-419/cancelar">Cancelar suscripción</a>',
          ),
        );
      case '/cancelar':
        estado.cancelada = true;
        return html(200, pagina('Suscripción cancelada'));
      case '/cambiar':
        estado.codigosPedidos++;
        return html(
          200,
          pagina(
            '<p>Revisa tu correo</p><form action="/es-419/cambiar-2"><input autocomplete="one-time-code" name="codigo"><button>Continuar</button></form>',
          ),
        );
      case '/cambiar-2':
        if (q('codigo') !== CODIGO) return html(200, pagina('Código incorrecto'));
        return html(
          200,
          pagina(
            '<p>Contraseña nueva</p><form action="/es-419/cambiar-3"><input type="password" name="nueva"><button>Guardar</button></form>',
          ),
        );
      case '/cambiar-3':
        estado.clave = q('nueva');
        return html(
          200,
          pagina('<p>Tu contraseña se cambió.</p><a href="/es-419/account">Volver</a>'),
        );
      case '/cerrar-todo':
        return html(
          200,
          pagina(
            '<p>Confirma tu contraseña</p><form action="/es-419/cerrar-todo-2"><input type="password" name="password"><button>Cerrar sesión</button></form>',
          ),
        );
      case '/cerrar-todo-2':
        if (q('password') === estado.clave) estado.cerradas++;
        return html(302, '', { location: '/es-419/account' });
      case '/edit-profiles':
        return html(
          200,
          pagina(
            `<h1>Editar perfiles</h1>${tarjetas}<a href="/es-419/add-profile">Agregar perfil</a>`,
          ),
        );
      case '/add-profile':
        return html(
          200,
          pagina(
            '<form action="/es-419/crear"><input type="text" name="profileName" aria-label="Nombre del perfil"><button>Guardar</button></form>',
          ),
        );
      case '/crear':
        estado.perfiles.push({ nombre: q('profileName'), pin: null });
        return html(302, '', { location: '/es-419/edit-profiles' });
      case '/edit-profile': {
        const p = perfil();
        if (!p) return html(404, pagina('No existe'));
        return html(
          200,
          pagina(`
            <form action="/es-419/renombrar"><input type="hidden" name="n" value="${esc(p.nombre)}">
            <input type="text" name="profileName" aria-label="Nombre del perfil" value="${esc(p.nombre)}"><button>Guardar</button></form>
            <a href="/es-419/pin?n=${encodeURIComponent(p.nombre)}">PIN del perfil</a>
            <button id="eliminar" onclick="document.getElementById('dlg').hidden=false">Eliminar perfil</button>
            <div id="dlg" role="dialog" hidden><p>¿Seguro?</p><a href="/es-419/borrar?n=${encodeURIComponent(p.nombre)}" role="button">Eliminar</a></div>`),
        );
      }
      case '/renombrar': {
        const p = perfil();
        if (p) p.nombre = q('profileName');
        return html(302, '', { location: '/es-419/edit-profiles' });
      }
      case '/borrar':
        estado.perfiles = estado.perfiles.filter((p) => p.nombre !== q('n'));
        return html(302, '', { location: '/es-419/edit-profiles' });
      case '/pin': {
        const p = perfil();
        if (!p) return html(404, pagina('No existe'));
        if (q('password') !== estado.clave) {
          return html(
            200,
            pagina(
              `<p>Escribe tu contraseña</p><form action="/es-419/pin"><input type="hidden" name="n" value="${esc(p.nombre)}"><input type="password" name="password"><button>Continuar</button></form>`,
            ),
          );
        }
        return html(
          200,
          pagina(`
            <form action="/es-419/guardar-pin"><input type="hidden" name="n" value="${esc(p.nombre)}">
            <label><input type="checkbox" name="on" value="1" ${p.pin ? 'checked' : ''}> Limitar el acceso a este perfil con un PIN</label>
            <input name="pin" maxlength="4" inputmode="numeric" value="">
            <button>Guardar</button></form>`),
        );
      }
      case '/guardar-pin': {
        const p = perfil();
        if (p) p.pin = q('on') ? q('pin') : null;
        return html(302, '', { location: '/es-419/edit-profiles' });
      }
    }
    html(404, pagina('No existe'));
  });
  return { servidor, estado };
}

/** Sitio parecido a Prime Video con el inicio de sesión de Amazon. */
function primeFalso() {
  const estado = { codigosPedidos: 0, dispositivos: 2, perfiles: ['Nathan', 'Niños'] };
  const servidor = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const q = (k: string) => url.searchParams.get(k) ?? '';
    const html = responder(res);
    const adentro = ['/settings', '/settings/devices', '/profiles', '/profiles/new'];
    if (adentro.includes(url.pathname) && !conSesion(req))
      return html(302, '', { location: '/ap/signin' });
    switch (url.pathname) {
      case '/ap/signin':
        return html(
          200,
          pagina(
            '<form action="/ap/clave"><input id="ap_email" name="email" type="email"><input id="continue" type="submit" value="Continuar"></form>',
          ),
        );
      case '/ap/clave':
        return html(
          200,
          pagina(
            '<form action="/ap/entrar"><input id="ap_password" name="password" type="password"><input type="checkbox" name="rememberMe"><input id="signInSubmit" type="submit" value="Iniciar sesión"></form>',
          ),
        );
      case '/ap/entrar':
        estado.codigosPedidos++;
        return html(
          200,
          pagina(
            '<p>Verificación requerida</p><form action="/ap/cvf"><input name="code"><input type="submit" value="Verificar"></form>',
          ),
        );
      case '/ap/cvf':
        if (q('code') !== CODIGO) return html(200, pagina('Código incorrecto'));
        return html(302, '', { location: '/settings', 'set-cookie': 'sesion=ok; Path=/' });
      case '/settings':
        return html(
          200,
          pagina(
            '<h1>Tu cuenta</h1><p>Membresía de Prime Video</p><p>Tu membresía se renovará el 10 de diciembre de 2026.</p>',
          ),
        );
      case '/settings/devices':
        if (q('quitar')) estado.dispositivos = Math.max(0, estado.dispositivos - 1);
        return html(
          200,
          pagina(
            `<h1>Tus dispositivos</h1>${Array.from({ length: estado.dispositivos }, () => '<a role="button" href="/settings/devices?quitar=1">Anular registro</a>').join('')}`,
          ),
        );
      case '/profiles':
        return html(
          200,
          pagina(
            `<h1>¿Quién está viendo?</h1><ul>${estado.perfiles.map((p) => `<li><a href="/profiles/edit?n=${encodeURIComponent(p)}" aria-label="${esc(p)}">${esc(p)}</a></li>`).join('')}</ul><a href="/profiles/new">Nuevo</a>`,
          ),
        );
      case '/profiles/new':
        return html(
          200,
          pagina(
            '<form action="/profiles/crear"><input type="text" name="name"><button>Guardar</button></form>',
          ),
        );
      case '/profiles/crear':
        estado.perfiles.push(q('name'));
        return html(302, '', { location: '/profiles' });
    }
    html(404, pagina('No existe'));
  });
  return { servidor, estado };
}

async function escuchar(s: Server): Promise<string> {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

describe.skipIf(!NAVEGADOR)('robot de Disney+ y Prime Video contra sitios de prueba', () => {
  const base = new RobotProveedor();
  const ayuda = new AyudaEnVivo();
  ayuda.vigilancia = 150;
  const robot = new RobotPlataformas(base, ayuda);
  let disney: ReturnType<typeof disneyFalso>;
  let prime: ReturnType<typeof primeFalso>;
  let sesionDisney: string | null = null;
  let sesionPrime: string | null = null;
  let ayudas: string[] = [];

  beforeAll(async () => {
    process.env['NAVEGADOR_RUTA'] = NAVEGADOR!;
    ritmoRobot(0.02);
    disney = disneyFalso();
    prime = primeFalso();
    const bd = await escuchar(disney.servidor);
    const bp = await escuchar(prime.servidor);
    robot.urlIp = `${bd}/ip`;
    robot.adaptadores = {
      disney: new AdaptadorDisney({
        inicio: `${bd}/`,
        login: `${bd}/es-419/login`,
        cuenta: `${bd}/es-419/account`,
        perfiles: `${bd}/es-419/select-profile`,
        editarPerfiles: `${bd}/es-419/edit-profiles`,
      }),
      prime: new AdaptadorPrime({
        inicio: `${bp}/`,
        ajustes: `${bp}/settings`,
        dispositivos: `${bp}/settings/devices`,
        perfiles: `${bp}/profiles`,
        membresia: `${bp}/mc`,
      }),
    };
  });
  afterAll(async () => {
    ritmoRobot(1);
    await base.onModuleDestroy();
    await new Promise((r) => disney.servidor.close(r));
    await new Promise((r) => prime.servidor.close(r));
  });

  function datos(estadoCodigos: () => number, clave = CLAVE): DatosCuenta {
    const antes = estadoCodigos();
    return {
      correo: 'cuenta1@serviciosnat.com',
      clave,
      pedirCodigo: async () => (estadoCodigos() > antes ? CODIGO : null),
    };
  }

  async function enDisney<T>(
    fn: (a: AdaptadorPlataforma, n: Navegante, d: DatosCuenta) => Promise<T>,
    d: DatosCuenta = datos(() => disney.estado.codigosPedidos),
    extra: Partial<PedidoTrabajo> = {},
  ) {
    ayudas = [];
    const r = await robot.trabajar(
      {
        tareaId: 't-disney',
        plataforma: 'disney',
        sesion: sesionDisney,
        entorno: {},
        datos: d,
        ...extra,
        alPedirAyuda: async (m) => {
          ayudas.push(m);
        },
        alSeguir: async () => undefined,
      },
      (a, n) => fn(a, n, d),
    );
    sesionDisney = r.sesion;
    return r.resultado;
  }

  it('Disney+: entra con la clave y el código del correo, y lee fecha y perfiles', async () => {
    const p = await enDisney((a, n, d) => a.leer(n, d));
    expect(disney.estado.codigosPedidos).toBe(1);
    expect(leerCuenta('disney', p.textoCuenta)).toMatchObject({
      situacion: 'al_dia',
      vencimiento: '2026-12-05',
    });
    expect(p.perfiles).toEqual([
      { nombre: 'Ana', conPin: null },
      { nombre: 'Luis', conPin: true },
    ]);
    expect(sesionDisney).toContain('sesion');
    // Llegó a la suscripción por los menús (ir directo da error) y no tocó «Cancelar».
    expect(disney.estado.suscripcionAbierta).toBeGreaterThan(0);
    expect(disney.estado.cancelada).toBe(false);
    expect(ayudas).toEqual([]);
  }, 120_000);

  it('Disney+: crea, renombra, pone PIN, quita PIN y borra perfiles con la sesión guardada', async () => {
    const lista = await enDisney(async (a, n, d) => {
      await a.crearPerfil(n, d, 'Pedro');
      await a.editarPerfil(n, d, 'Ana', 'Ana TV');
      await a.ponerPin(n, d, 'Pedro', '1234');
      await a.quitarPin(n, d, 'Luis');
      return a.perfiles(n, d);
    });
    expect(disney.estado.codigosPedidos).toBe(1);
    expect(lista.map((p) => p.nombre)).toEqual(['Ana TV', 'Luis', 'Pedro']);
    expect(disney.estado.perfiles).toEqual([
      { nombre: 'Ana TV', pin: null },
      { nombre: 'Luis', pin: null },
      { nombre: 'Pedro', pin: '1234' },
    ]);
    await enDisney((a, n, d) => a.borrarPerfil(n, d, 'Pedro'));
    expect(disney.estado.perfiles.map((p) => p.nombre)).toEqual(['Ana TV', 'Luis']);
    expect(ayudas).toEqual([]);
  }, 180_000);

  it('Disney+: saca todos los dispositivos y cambia la contraseña con el código', async () => {
    await enDisney((a, n, d) => a.cerrarSesiones(n, d));
    expect(disney.estado.cerradas).toBe(1);
    await enDisney((a, n, d) => a.cambiarClave(n, d, 'Nueva-Clave-22'));
    expect(disney.estado.clave).toBe('Nueva-Clave-22');
    expect(ayudas).toEqual([]);
  }, 180_000);

  it('Disney+: con captcha pide ayuda en vivo y sigue cuando la persona lo resuelve', async () => {
    sesionDisney = null;
    disney.estado.captcha = true;
    disney.estado.pideCodigo = false;
    let vista: Awaited<ReturnType<AyudaEnVivo['ver']>> | null = null;
    const persona = (async () => {
      for (let i = 0; i < 200 && !ayuda.hay('t-disney'); i++)
        await new Promise((r) => setTimeout(r, 100));
      vista = await ayuda.ver('t-disney');
      // Lo que haría la persona: clic en «Verificar» según la imagen.
      await ayuda.gesto('t-disney', { tipo: 'clic', x: 60 / 1280, y: 100 / 800 }).catch(() => null);
      for (let i = 0; i < 50 && ayuda.hay('t-disney'); i++) {
        await new Promise((r) => setTimeout(r, 200));
      }
      if (ayuda.hay('t-disney')) await ayuda.gesto('t-disney', { tipo: 'listo' });
    })();
    const p = await enDisney(
      (a, n, d) => a.leer(n, d),
      datos(() => disney.estado.codigosPedidos, 'Nueva-Clave-22'),
    );
    await persona;
    expect(vista!.imagen.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(vista!.mensaje).toContain('captcha');
    expect(ayudas.length).toBeGreaterThan(0);
    expect(p.textoCuenta).toContain('Disney+ Premium');
  }, 180_000);

  /** Clic de la «persona» sobre un elemento de la página del robot (como en el panel). */
  async function clicEn(selector: string) {
    const page = (ayuda as unknown as { pendientes: Map<string, { page: Page }> }).pendientes.get(
      't-disney',
    )!.page;
    const caja = (await page.locator(selector).first().boundingBox())!;
    const tam = page.viewportSize()!;
    await ayuda.gesto('t-disney', {
      tipo: 'clic',
      x: (caja.x + caja.width / 2) / tam.width,
      y: (caja.y + caja.height / 2) / tam.height,
    });
  }

  async function hasta(cond: () => boolean | Promise<boolean>, ms = 60_000) {
    const fin = Date.now() + ms;
    while (!(await cond())) {
      if (Date.now() > fin) throw new Error('No pasó a tiempo');
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  it('Disney+: se ve en vivo y se le puede tomar el control', async () => {
    const vistas: string[] = [];
    const persona = (async () => {
      // Mientras trabaja solo: pantalla en vivo, sin poder hacer clic.
      await hasta(async () => {
        const v = await ayuda.ver('t-disney').catch(() => null);
        if (v && !v.esperando) {
          vistas.push(v.mensaje);
          expect(v.salida).toBe('Sale con la IP 127.0.0.1 (CO) del servidor');
        }
        return vistas.length > 0;
      });
      await expect(ayuda.gesto('t-disney', { tipo: 'clic', x: 0.5, y: 0.5 })).rejects.toMatchObject(
        { codigo: 'SIN_CONTROL' },
      );
      await ayuda.gesto('t-disney', { tipo: 'tomar' });
      await hasta(() => ayuda.hay('t-disney'));
      const v = await ayuda.ver('t-disney');
      expect(v.esperando).toBe(true);
      expect(v.mensaje).toContain('Tienes el control');
      await ayuda.gesto('t-disney', { tipo: 'listo' });
    })();
    const p = await enDisney(
      (a, n, d) => a.leer(n, d),
      datos(() => disney.estado.codigosPedidos, 'Nueva-Clave-22'),
    );
    await persona;
    expect(vistas[0]!.length).toBeGreaterThan(3);
    expect(ayudas.some((m) => m.includes('Tienes el control'))).toBe(true);
    expect(leerCuenta('disney', p.textoCuenta).vencimiento).toBe('2026-12-05');
    // Al terminar ya no hay nada que mirar.
    await expect(ayuda.ver('t-disney')).rejects.toMatchObject({ codigo: 'SIN_AYUDA' });
  }, 120_000);

  it('Disney+: aprende lo que pulsa la persona y la próxima vez lo hace solo', async () => {
    disney.estado.opcionCuenta = 'Mi perfil y cuenta';
    const aprendido: Record<string, string[]> = {};
    const guardados: string[] = [];
    const pedido: Partial<PedidoTrabajo> = {
      aprendido,
      alAprender: async (paso, texto) => {
        guardados.push(`${paso} → ${texto}`);
        (aprendido[paso] ??= []).unshift(texto);
      },
    };
    const d = () => datos(() => disney.estado.codigosPedidos, 'Nueva-Clave-22');
    const persona = (async () => {
      await hasta(() => ayuda.hay('t-disney'));
      expect(ayuda.mensaje('t-disney')).toContain('Cuenta');
      // Desde la página de error: inicio → menú del perfil → «Mi perfil y cuenta».
      await clicEn('a[href="/es-419/home"]');
      await clicEn('button[aria-haspopup]');
      await clicEn('a[role="menuitem"][href="/es-419/account"]');
    })();
    const p = await enDisney((a, n, dd) => a.leer(n, dd), d(), pedido);
    await persona;
    expect(guardados).toEqual(['Cuenta → Mi perfil y cuenta']);
    expect(leerCuenta('disney', p.textoCuenta).vencimiento).toBe('2026-12-05');

    // La próxima vez lo encuentra solo, sin pedir ayuda.
    const p2 = await enDisney((a, n, dd) => a.leer(n, dd), d(), pedido);
    expect(ayudas).toEqual([]);
    expect(leerCuenta('disney', p2.textoCuenta).vencimiento).toBe('2026-12-05');
    disney.estado.opcionCuenta = 'Cuenta';
  }, 180_000);

  it('Disney+: si todos los perfiles tienen PIN, entra con el PIN guardado en la web', async () => {
    disney.estado.todosConPin = true;
    disney.estado.perfiles = disney.estado.perfiles.map((p, i) => ({
      ...p,
      pin: p.pin ?? `${i + 1}${i + 1}${i + 1}${i + 1}`,
    }));
    const pinDe = async (nombre: string) =>
      disney.estado.perfiles.find((p) => p.nombre === nombre)?.pin ?? null;
    const base = datos(() => disney.estado.codigosPedidos, 'Nueva-Clave-22');
    const p = await enDisney((a, n, d) => a.leer(n, d), { ...base, pinDe });
    expect(disney.estado.pinUsado).toMatch(/^Ana TV:1111$/);
    expect(leerCuenta('disney', p.textoCuenta).vencimiento).toBe('2026-12-05');
    expect(ayudas).toEqual([]);
    disney.estado.todosConPin = false;
  }, 120_000);

  it('Disney+: si la clave de la web está mal, se detiene sin insistir', async () => {
    sesionDisney = null;
    const e = await enDisney(
      (a, n, d) => a.leer(n, d),
      datos(() => disney.estado.codigosPedidos, 'mala'),
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorCuenta);
    expect((e as ErrorCuenta).motivo).toBe('CLAVE_INCORRECTA');
  }, 120_000);

  async function enPrime<T>(
    fn: (a: AdaptadorPlataforma, n: Navegante, d: DatosCuenta) => Promise<T>,
  ) {
    const d = datos(() => prime.estado.codigosPedidos);
    const r = await robot.trabajar(
      {
        tareaId: 't-prime',
        plataforma: 'prime',
        sesion: sesionPrime,
        entorno: {},
        datos: d,
        alPedirAyuda: async (m) => {
          ayudas.push(m);
        },
        alSeguir: async () => undefined,
      },
      (a, n) => fn(a, n, d),
    );
    sesionPrime = r.sesion;
    return r.resultado;
  }

  it('Prime Video: entra por Amazon con código, lee la renovación, dispositivos y perfiles', async () => {
    ayudas = [];
    const p = await enPrime((a, n, d) => a.leer(n, d));
    expect(prime.estado.codigosPedidos).toBe(1);
    expect(leerCuenta('prime', p.textoCuenta)).toMatchObject({
      situacion: 'al_dia',
      vencimiento: '2026-12-10',
    });
    expect(p.dispositivos).toBe(2);
    expect(p.perfiles?.map((x) => x.nombre)).toEqual(['Nathan', 'Niños']);
  }, 120_000);

  it('Prime Video: saca los dispositivos y crea un perfil', async () => {
    await enPrime((a, n, d) => a.cerrarSesiones(n, d));
    expect(prime.estado.dispositivos).toBe(0);
    const lista = await enPrime(async (a, n, d) => {
      await a.crearPerfil(n, d, 'Sala');
      return a.perfiles(n, d);
    });
    expect(lista.map((x) => x.nombre)).toEqual(['Nathan', 'Niños', 'Sala']);
    expect(prime.estado.codigosPedidos).toBe(1);
    expect(ayudas).toEqual([]);
  }, 180_000);
});
