import { type ChildProcess, spawn } from 'node:child_process';
import { createServer, request, type Server } from 'node:http';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { ejecutarSql, ingresar, reiniciarLimiteIngreso } from './ayudas';

// La sesión no se cierra sola: recargar, navegar, varias pestañas, reabrir el navegador,
// horas sin usarla y fallos pasajeros de la API. Solo caduca o la cierra la persona.
test.describe.configure({ mode: 'serial' });

const CORREO = 'cliente@nv.test';
const PUERTO_API = 4000;
/** Segunda web, igual que la de las pruebas pero con una API que falla cuando se le pide. */
const PUERTO_WEB_INESTABLE = 3101;
const PUERTO_API_INESTABLE = 4101;
const WEB_INESTABLE = `http://localhost:${PUERTO_WEB_INESTABLE}`;

let contexto: BrowserContext;
let page: Page;
let apiInestable: Server;
let webInestable: ChildProcess;
/** Cuántas lecturas de la sesión fallan con 503 antes de volver a responder bien. */
let fallosPendientes = 0;
let demoraMs = 0;

const cookieSesion = async (c = contexto) =>
  (await c.cookies()).find((galleta) => galleta.name === 'nv_sesion');

/** Simula que pasaron horas y descarta lo que la API tenga en memoria (cualquier POST lo hace). */
async function pasarHoras(horas: number) {
  ejecutarSql(
    `UPDATE sesiones SET ultima_actividad_en = ultima_actividad_en - interval '${horas} hours', expira_en = expira_en - interval '${horas} hours' WHERE usuario_id = (SELECT id FROM usuarios WHERE correo = '${CORREO}');`,
  );
  await page.request.post('/api/v1/no-existe', { data: {} });
}

test.beforeAll(async ({ browser }) => {
  apiInestable = createServer((peticion, respuesta) => {
    if (peticion.url === '/api/v1/auth/sesion' && fallosPendientes > 0) {
      fallosPendientes -= 1;
      respuesta.writeHead(503).end();
      return;
    }
    setTimeout(() => {
      const reenvio = request(
        {
          port: PUERTO_API,
          path: peticion.url,
          method: peticion.method,
          headers: peticion.headers,
        },
        (r) => {
          respuesta.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(respuesta);
        },
      );
      reenvio.on('error', () => respuesta.writeHead(502).end());
      peticion.pipe(reenvio);
    }, demoraMs);
  }).listen(PUERTO_API_INESTABLE);
  webInestable = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-p', String(PUERTO_WEB_INESTABLE)],
    {
      env: { ...process.env, API_URL_INTERNA: `http://localhost:${PUERTO_API_INESTABLE}` },
      stdio: 'ignore',
    },
  );
  await expect
    .poll(
      () =>
        fetch(`${WEB_INESTABLE}/marca/marca.webp`).then(
          (r) => r.ok,
          () => false,
        ),
      {
        timeout: 25_000,
      },
    )
    .toBe(true);

  reiniciarLimiteIngreso();
  contexto = await browser.newContext();
  page = await contexto.newPage();
  await ingresar(page, CORREO);
  await expect(page).toHaveURL(/\/cuenta$/);
});

test.afterAll(async () => {
  await contexto.close();
  webInestable.kill();
  apiInestable.closeAllConnections();
  await new Promise((listo) => apiInestable.close(listo));
});

test('sigue abierta al recargar, navegar y volver a abrir el navegador', async ({ browser }) => {
  await page.reload();
  await expect(page).toHaveURL(/\/cuenta$/);
  for (const ruta of ['/', '/catalogo', '/cuenta/facturas', '/cuenta/billetera', '/panel']) {
    await page.goto(ruta);
    await expect(page).not.toHaveURL(/\/ingresar/);
  }
  // Cookie persistente de 30 días: no se pierde al cerrar el navegador.
  const cookie = await cookieSesion();
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
  const dias = ((cookie?.expires ?? 0) * 1000 - Date.now()) / 86_400_000;
  expect(dias).toBeGreaterThan(29.9);
  expect(dias).toBeLessThanOrEqual(30);

  const reabierto = await browser.newContext({ storageState: await contexto.storageState() });
  const otra = await reabierto.newPage();
  await otra.goto('/cuenta');
  await expect(otra).toHaveURL(/\/cuenta$/);
  await reabierto.close();
});

test('sigue abierta tras una noche y varios días de uso', async () => {
  for (const horas of [10, 24, 24]) {
    await pasarHoras(horas);
    await page.goto('/cuenta');
    await expect(page).toHaveURL(/\/cuenta$/);
  }
});

test('varias pestañas a la vez no la cierran', async () => {
  await pasarHoras(3);
  const pestanas = await Promise.all(Array.from({ length: 6 }, () => contexto.newPage()));
  const rutas = ['/cuenta', '/cuenta/facturas', '/cuenta/billetera'];
  await Promise.all(pestanas.map((p, i) => p.goto(rutas[i % rutas.length]!)));
  for (const p of pestanas) await expect(p).toHaveURL(/\/cuenta/);
  await Promise.all(pestanas.map((p) => p.close()));
  expect(await cookieSesion()).toBeDefined();
});

test('un fallo pasajero o una API lenta no mandan a ingresar', async () => {
  fallosPendientes = 2;
  await page.goto(`${WEB_INESTABLE}/cuenta`);
  await expect(page).toHaveURL(`${WEB_INESTABLE}/cuenta`);
  await expect(page.getByRole('navigation', { name: 'Mi cuenta' })).toBeVisible();

  demoraMs = 1_500;
  await page.goto(`${WEB_INESTABLE}/cuenta/facturas`);
  demoraMs = 0;
  await expect(page).toHaveURL(`${WEB_INESTABLE}/cuenta/facturas`);
  await expect(page.getByRole('navigation', { name: 'Mi cuenta' })).toBeVisible();
});

test('con la API caída se ve el error con «Reintentar» y la sesión sigue viva', async () => {
  for (const ruta of ['/cuenta', '/verificacion-2fa']) {
    fallosPendientes = Number.POSITIVE_INFINITY;
    await page.goto(WEB_INESTABLE + ruta);
    await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
    await expect(page).toHaveURL(WEB_INESTABLE + ruta);
    expect(await cookieSesion()).toBeDefined();
    fallosPendientes = 0;
  }
  await page.goto(`${WEB_INESTABLE}/cuenta`);
  await expect(page.getByRole('navigation', { name: 'Mi cuenta' })).toBeVisible();
});

test('una cookie vieja con el otro nombre no tapa la sesión válida', async () => {
  await contexto.addCookies([
    { name: '__Host-nv_sesion', value: 'vieja', url: 'https://localhost', secure: true },
  ]);
  await page.goto('/cuenta');
  await expect(page).toHaveURL(/\/cuenta$/);
  await contexto.clearCookies({ name: '__Host-nv_sesion' });
});

test('se cierra de verdad al caducar y al pulsar «Cerrar sesión»', async () => {
  await pasarHoras(7 * 24 + 1);
  await page.goto('/cuenta');
  await expect(page).toHaveURL(/\/ingresar/);

  await ingresar(page, CORREO);
  await expect(page).toHaveURL(/\/cuenta$/);
  await page.getByRole('button', { name: 'Cerrar sesión' }).first().click();
  await expect(page).toHaveURL(/\/ingresar/);
  expect(await cookieSesion()).toBeUndefined();
  await page.goto('/cuenta');
  await expect(page).toHaveURL(/\/ingresar/);
});
