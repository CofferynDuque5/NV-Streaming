import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leerCuentaSpotify } from '../../src/codigos/leer-spotify.js';
import { CaptchasSpotify } from '../../src/codigos/captcha-spotify.js';
import { RobotProveedor } from '../../src/codigos/robot-proveedor.js';
import { ErrorSpotify, RobotSpotify, ritmoSpotify } from '../../src/codigos/robot-spotify.js';

const NAVEGADOR = [
  process.env['NAVEGADOR_PRUEBAS'],
  '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome',
].find((r) => r && existsSync(r));

const CODIGO = '482913';

/** Sitio parecido a Spotify: entrar con código de 6 dígitos, cuenta y plan familiar. */
function spotifyFalso() {
  const estado = {
    captcha: false,
    codigosPedidos: 0,
    pideClave: true,
    rechazos: 0,
    clave: 'Clave-Vieja-123',
    apps: ['Shazam', 'Discord'],
  };
  const pagina = (cuerpo: string) =>
    `<!doctype html><html lang="es"><body><main>${cuerpo}</main></body></html>`;
  const servidor = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const conSesion = /sp_dc=ok/.test(req.headers.cookie ?? '');
    const html = (codigo: number, cuerpo: string, extra: Record<string, string> = {}) => {
      res.writeHead(codigo, { 'content-type': 'text/html; charset=utf-8', ...extra });
      res.end(cuerpo);
    };
    if (url.pathname.startsWith('/account/')) {
      if (!conSesion) return html(302, '', { location: '/login' });
      if (url.pathname === '/account/overview/') {
        return html(
          200,
          pagina(
            '<h1>Tu cuenta</h1><section><h2>Tu plan</h2><p>Premium Familiar</p><p>Tu próxima factura es de US$ 10,99 y se cobrará el 5/12/26.</p></section><a href="/account/sign-out-everywhere/">Cerrar sesión en todas partes</a>',
          ),
        );
      }
      if (url.pathname === '/account/apps/') {
        const filas = estado.apps
          .map(
            (a) =>
              `<li>${a} <button onclick="fetch('/quitar-app?n=${a}',{method:'POST'}).then(()=>this.parentNode.remove())">Quitar acceso</button></li>`,
          )
          .join('');
        return html(200, pagina(`<h1>Apps</h1><ul>${filas}</ul>`));
      }
      if (url.pathname === '/account/change-password/') {
        return html(
          200,
          pagina(`<h1>Cambiar contraseña</h1>
            <input type="password" id="a"><input type="password" id="b"><input type="password" id="c">
            <button id="g">Establecer nueva contraseña</button><p id="r"></p>
            <script>
              document.getElementById('g').onclick = async () => {
                const q = new URLSearchParams({ a: a.value, b: b.value, c: c.value });
                const t = await (await fetch('/cambiar-clave?' + q, { method: 'POST' })).text();
                document.getElementById('r').textContent = t;
              };
            </script>`),
        );
      }
      if (url.pathname === '/account/sign-out-everywhere/') {
        return html(
          200,
          pagina(
            '<h1>Cerrar sesión en todas partes</h1><button onclick="location.href=\'/cerrar-todo\'">Cerrar sesión en todas partes</button>',
          ),
        );
      }
      if (url.pathname === '/account/family/') {
        return html(
          200,
          pagina(
            '<h1>Premium Familiar</h1><ul><li data-testid="member-row">Principal</li><li data-testid="member-row">Ana</li><li data-testid="member-row">Luis</li><li data-testid="invite-member">Invitar</li></ul>',
          ),
        );
      }
      return html(404, pagina('No existe'));
    }
    if (url.pathname === '/login') {
      if (estado.captcha)
        return html(
          200,
          pagina(
            '<p>Confirma que no eres un robot</p><iframe title="reCAPTCHA"></iframe><button id="verificar" style="margin:40px;padding:20px" onclick="location.href=\'/resuelto\'">Verificar</button>',
          ),
        );
      return html(
        200,
        pagina(`
          <div class="grecaptcha-badge" style="visibility:hidden;position:fixed;bottom:14px;right:-186px;width:256px;height:60px"><iframe title="reCAPTCHA" src="about:blank?k=x&size=invisible" width="256" height="60"></iframe></div>
          <iframe title="recaptcha challenge expires in two minutes" src="about:blank?bframe" style="width:400px;height:580px;visibility:hidden"></iframe>
          <input id="login-username" placeholder="Correo">
          <button id="login-button">Continuar</button>
          <div id="paso2"></div>
          <p>Este sitio está protegido por reCAPTCHA y se aplican la Política de privacidad y los Términos del servicio de Google.</p>
          <script>
            const paso2 = document.getElementById('paso2');
            const pedirCodigo = () => {
              fetch('/enviar-codigo', { method: 'POST' });
              paso2.innerHTML = '<p>Escribe el código de 6 dígitos</p><input autocomplete="one-time-code" id="otp" maxlength="6"><button id="entrar">Iniciar sesión</button>';
              document.getElementById('entrar').onclick = () => {
                location.href = '/verificar?codigo=' + document.getElementById('otp').value;
              };
            };
            // Como el filtro de Spotify: si el navegador se delata como robot, rechaza siempre.
            let rechazos = navigator.webdriver ? 99 : ${estado.rechazos};
            document.getElementById('login-button').onclick = () => {
              if (rechazos > 0) {
                rechazos--;
                paso2.innerHTML = '<div role="alert">Ha habido un error. Inténtalo de nuevo o visita nuestra zona de ayuda.</div>';
                return;
              }
              document.getElementById('login-button').remove();
              if (${estado.pideClave}) {
                paso2.innerHTML = '<input type="password" id="login-password"><button id="sin-clave">Iniciar sesión sin contraseña</button>';
                document.getElementById('sin-clave').onclick = pedirCodigo;
              } else pedirCodigo();
            };
          </script>`),
      );
    }
    if (url.pathname === '/quitar-app') {
      estado.apps = estado.apps.filter((a) => a !== url.searchParams.get('n'));
      res.writeHead(204);
      return res.end();
    }
    if (url.pathname === '/cambiar-clave') {
      const [a, b, c] = ['a', 'b', 'c'].map((k) => url.searchParams.get(k));
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      if (a !== estado.clave) return res.end('La contraseña actual es incorrecta.');
      if (b !== c) return res.end('Las contraseñas no coinciden.');
      estado.clave = b!;
      return res.end('Tu contraseña se ha actualizado.');
    }
    if (url.pathname === '/cerrar-todo') {
      return html(302, '', { location: '/login', 'set-cookie': 'sp_dc=; Path=/; Max-Age=0' });
    }
    if (url.pathname === '/resuelto') {
      estado.captcha = false;
      return html(302, '', { location: '/login' });
    }
    if (url.pathname === '/enviar-codigo') {
      estado.codigosPedidos++;
      res.writeHead(204);
      return res.end();
    }
    if (url.pathname === '/verificar') {
      if (url.searchParams.get('codigo') !== CODIGO) return html(200, pagina('Código incorrecto'));
      return html(302, '', { location: '/account/overview/', 'set-cookie': 'sp_dc=ok; Path=/' });
    }
    html(404, pagina('No existe'));
  });
  return { servidor, estado };
}

describe.skipIf(!NAVEGADOR)('robot de Spotify contra un sitio de prueba', () => {
  let servidor: Server;
  let estado: ReturnType<typeof spotifyFalso>['estado'];
  const base = new RobotProveedor();
  const robot = new RobotSpotify(base);

  beforeAll(async () => {
    process.env['NAVEGADOR_RUTA'] = NAVEGADOR!;
    ritmoSpotify(0.02);
    ({ servidor, estado } = spotifyFalso());
    await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
    const b = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
    robot.urls = {
      cuenta: `${b}/account/overview/`,
      familia: `${b}/account/family/`,
      plan: `${b}/account/subscription/`,
      login: `${b}/login`,
      apps: `${b}/account/apps/`,
      clave: `${b}/account/change-password/`,
      cerrarSesiones: `${b}/account/sign-out-everywhere/`,
    };
  });
  afterAll(async () => {
    ritmoSpotify(1);
    await base.onModuleDestroy();
    await new Promise((r) => servidor.close(r));
  });

  let sesion: string | null = null;

  it('entra con el código del correo y lee vencimiento y cupos', async () => {
    let desdeVisto: Date | null = null;
    const r = await robot.revisar({
      correo: 'familia1@serviciosnat.com',
      sesion: null,
      pedirCodigo: async (desde) => {
        desdeVisto = desde;
        return estado.codigosPedidos > 0 ? CODIGO : null;
      },
    });
    expect(desdeVisto).toBeInstanceOf(Date);
    expect(estado.codigosPedidos).toBe(1);
    expect(r.miembrosContados).toBe(3);
    expect(r.sesion).toContain('sp_dc');
    expect(leerCuentaSpotify(r.textoCuenta, r.textoFamilia, r.miembrosContados)).toMatchObject({
      situacion: 'al_dia',
      vencimiento: '2026-12-05',
      cuposUsados: 3,
      cuposTotal: 6,
    });
    // El diagnóstico no guarda correos ni números largos.
    expect(JSON.stringify(r.diagnostico)).not.toContain('serviciosnat');
    sesion = r.sesion;
  }, 120_000);

  it('con la sesión guardada no vuelve a pedir código', async () => {
    const r = await robot.revisar({
      correo: 'familia1@serviciosnat.com',
      sesion,
      pedirCodigo: async () => {
        throw new Error('no debía pedir código');
      },
    });
    expect(estado.codigosPedidos).toBe(1);
    expect(r.textoCuenta).toContain('Premium Familiar');
  }, 60_000);

  it('quita el acceso de las apps conectadas', async () => {
    const pedido = {
      correo: 'familia1@serviciosnat.com',
      sesion,
      pedirCodigo: async () => null,
    };
    const r = await robot.accion(pedido, { tipo: 'quitar_apps' });
    expect(r).toMatchObject({ mensaje: 'Se quitó el acceso a 2 apps.', confirmada: true });
    expect(estado.apps).toEqual([]);
    expect(r.sesion).toContain('sp_dc');
    const otra = await robot.accion(pedido, { tipo: 'quitar_apps' });
    expect(otra.mensaje).toBe('No había apps conectadas.');
  }, 120_000);

  it('cambia la contraseña solo con la actual correcta', async () => {
    const pedido = {
      correo: 'familia1@serviciosnat.com',
      sesion,
      pedirCodigo: async () => null,
    };
    const mal = await robot
      .accion(pedido, { tipo: 'cambiar_clave', claveActual: 'otra', claveNueva: 'Nueva-Clave-456' })
      .catch((x: unknown) => x);
    expect(mal).toBeInstanceOf(ErrorSpotify);
    expect((mal as ErrorSpotify).motivo).toBe('ACCION');
    expect(estado.clave).toBe('Clave-Vieja-123');
    // El diagnóstico nunca lleva las claves.
    expect(JSON.stringify((mal as ErrorSpotify).diagnostico)).not.toContain('Nueva-Clave-456');

    const r = await robot.accion(pedido, {
      tipo: 'cambiar_clave',
      claveActual: 'Clave-Vieja-123',
      claveNueva: 'Nueva-Clave-456',
    });
    expect(r).toMatchObject({ mensaje: 'Se cambió la contraseña en Spotify.', confirmada: true });
    expect(estado.clave).toBe('Nueva-Clave-456');
    expect(JSON.stringify(r.diagnostico)).not.toContain('Nueva-Clave-456');
  }, 120_000);

  it('cierra la sesión en todos los dispositivos', async () => {
    const r = await robot.accion(
      { correo: 'familia1@serviciosnat.com', sesion, pedirCodigo: async () => null },
      { tipo: 'cerrar_sesiones' },
    );
    expect(r).toMatchObject({
      mensaje: 'Se cerró la sesión en todos los dispositivos.',
      confirmada: true,
      sesion: null,
    });
  }, 120_000);

  it('si no llega el código, avisa', async () => {
    estado.pideClave = false;
    const e = await robot
      .revisar({ correo: 'familia2@serviciosnat.com', sesion: null, pedirCodigo: async () => null })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorSpotify);
    expect((e as ErrorSpotify).motivo).toBe('SIN_CODIGO');
  }, 120_000);

  it('si Spotify dice «Ha habido un error», escribe el correo y reintenta una vez', async () => {
    estado.pideClave = false;
    estado.rechazos = 1;
    const antes = estado.codigosPedidos;
    const r = await robot.revisar({
      correo: 'familia4@serviciosnat.com',
      sesion: null,
      pedirCodigo: async () => (estado.codigosPedidos > antes ? CODIGO : null),
    });
    expect(estado.codigosPedidos).toBe(antes + 1);
    expect(r.textoCuenta).toContain('Premium Familiar');
  }, 120_000);

  it('si el error sigue, se detiene como captcha sin pedir código', async () => {
    estado.rechazos = 5;
    const antes = estado.codigosPedidos;
    const e = await robot
      .revisar({
        correo: 'familia5@serviciosnat.com',
        sesion: null,
        pedirCodigo: async () => CODIGO,
      })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorSpotify);
    expect((e as ErrorSpotify).motivo).toBe('CAPTCHA');
    expect((e as ErrorSpotify).message).toContain('Ha habido un error');
    expect((e as ErrorSpotify).diagnostico?.paso).toBe('rechazo');
    expect(estado.codigosPedidos).toBe(antes);
    estado.rechazos = 0;
  }, 120_000);

  it('ante un captcha se detiene sin insistir', async () => {
    estado.captcha = true;
    const e = await robot
      .revisar({
        correo: 'familia3@serviciosnat.com',
        sesion: null,
        pedirCodigo: async () => CODIGO,
      })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorSpotify);
    expect((e as ErrorSpotify).motivo).toBe('CAPTCHA');
  }, 60_000);
  it('con alguien en el panel, el captcha se resuelve a mano y el robot sigue', async () => {
    estado.captcha = true;
    estado.pideClave = false;
    const captchas = new CaptchasSpotify();
    captchas.vigilancia = 150;
    const antes = estado.codigosPedidos;
    let vista: Awaited<ReturnType<CaptchasSpotify['ver']>> | null = null;
    const r = await robot.revisar({
      correo: 'familia6@serviciosnat.com',
      sesion: null,
      pedirCodigo: async () => (estado.codigosPedidos > antes ? CODIGO : null),
      resolverCaptcha: async (page) => {
        const espera = captchas.esperar('c6', page);
        // Lo que haría la persona: mira la imagen y hace clic en «Verificar».
        await new Promise((ok) => setTimeout(ok, 200));
        vista = await captchas.ver('c6');
        const caja = await page.locator('#verificar').boundingBox();
        // Si se resuelve al instante, ya no hay captcha que mostrar después del clic.
        await captchas
          .clic('c6', Math.round(caja!.x + 10), Math.round(caja!.y + 10))
          .catch(() => undefined);
        return espera;
      },
    });
    expect(vista!.imagen.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(vista!.ancho).toBe(1366);
    expect(captchas.hay('c6')).toBe(false);
    expect(estado.codigosPedidos).toBe(antes + 1);
    expect(r.textoCuenta).toContain('Premium Familiar');
  }, 120_000);

  it('si nadie resuelve el captcha a tiempo, se detiene', async () => {
    estado.captcha = true;
    const captchas = new CaptchasSpotify();
    captchas.espera = 1_000;
    captchas.vigilancia = 150;
    const e = await robot
      .revisar({
        correo: 'familia7@serviciosnat.com',
        sesion: null,
        pedirCodigo: async () => CODIGO,
        resolverCaptcha: (page) => captchas.esperar('c7', page),
      })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorSpotify);
    expect((e as ErrorSpotify).motivo).toBe('CAPTCHA');
    expect((e as ErrorSpotify).message).toContain('nadie lo resolvió');
    expect(captchas.hay('c7')).toBe(false);
    await expect(captchas.ver('c7')).rejects.toThrow();
  }, 60_000);
});
