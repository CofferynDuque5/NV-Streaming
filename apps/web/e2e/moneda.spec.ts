import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { ejecutarSql, ingresar } from './ayudas';

// El navegador de las pruebas pide las páginas en es-ES: antes, eso mostraba euros a todo
// el que no tuviera la cabecera de país de Cloudflare.
const IP = { PE: '190.43.1.1', VE: '190.202.1.1', AR: '181.46.1.1', CO: '181.49.1.1' };

async function esperarMoneda(page: Page, codigo: string) {
  const boton = page.getByRole('button', { name: /Cambiar moneda/ });
  await boton.click();
  const menu = page.getByRole('navigation', { name: 'Moneda' });
  await expect(menu.locator('[aria-current=true]')).toContainText(codigo);
  await boton.click();
}

const elegida = async (c: BrowserContext) =>
  (await c.cookies()).find((k) => k.name === 'nv_moneda_elegida')?.value;

for (const [origen, cabeceras, codigo] of [
  ['Perú por Cloudflare', { 'cf-ipcountry': 'PE' }, 'PEN'],
  ['Perú por IP, sin Cloudflare', { 'x-real-ip': IP.PE, 'x-forwarded-for': IP.PE }, 'PEN'],
  ['Perú con el navegador en inglés', { 'x-real-ip': IP.PE, 'accept-language': 'en-US' }, 'PEN'],
  ['Venezuela', { 'x-real-ip': IP.VE }, 'VES'],
  ['Argentina', { 'x-real-ip': IP.AR }, 'ARS'],
  ['Colombia', { 'x-real-ip': IP.CO }, 'COP'],
  ['España', { 'cf-ipcountry': 'ES' }, 'EUR'],
  ['Estados Unidos', { 'cf-ipcountry': 'US' }, 'USD'],
  ['México', { 'cf-ipcountry': 'MX' }, 'USD'],
  ['Chile', { 'cf-ipcountry': 'CL' }, 'USD'],
  ['un país desconocido', { 'cf-ipcountry': 'XX', 'x-real-ip': '172.18.0.1' }, 'USD'],
  ['localhost', {}, 'USD'],
] as [string, Record<string, string>, string][]) {
  test(`primera visita desde ${origen}: ${codigo}`, async ({ page, context }) => {
    await page.setExtraHTTPHeaders(cabeceras);
    const r = await page.goto('/catalogo');
    // La página es de cada visita: ningún proxy ni navegador puede compartirla.
    expect(r?.headers()['cache-control']).toMatch(/no-store/);
    await esperarMoneda(page, codigo);
    expect(await elegida(context)).toBeUndefined();
  });
}

test('visitas de países distintos no se mezclan', async ({ request }) => {
  const paises = ['PE', 'ES', 'VE', 'US', 'PE', 'AR'];
  const nombres = { PE: 'Sol', ES: 'Euro', VE: 'Bolívar', US: 'Dólar', AR: 'Peso argentino' };
  const paginas = await Promise.all(
    paises.map((p) =>
      request.get('/catalogo', { headers: { 'cf-ipcountry': p } }).then((r) => r.text()),
    ),
  );
  paginas.forEach((html, i) =>
    expect(html).toContain(`Moneda: ${nombres[paises[i] as keyof typeof nombres]}. Cambiar`),
  );
});

test('la elección se mantiene al recargar y navegar, con la misma moneda en toda la tienda', async ({
  page,
  context,
}) => {
  await page.setExtraHTTPHeaders({ 'cf-ipcountry': 'PE' });
  await page.goto('/catalogo');
  await page.getByRole('button', { name: /Cambiar moneda/ }).click();
  await page
    .getByRole('navigation', { name: 'Moneda' })
    .getByRole('link', { name: /^COP/ })
    .click();
  // El enlace queda limpio: compartirlo no lleva la moneda a otra persona.
  await expect(page).toHaveURL(/\/catalogo$/);
  await expect(page.getByRole('button', { name: /Moneda: Peso colombiano/ })).toBeVisible();
  expect(await elegida(context)).toBe('COP');

  await page.reload();
  await esperarMoneda(page, 'COP');
  for (const ruta of ['/', '/catalogo/nv-cine', '/carrito']) {
    await page.goto(ruta);
    await esperarMoneda(page, 'COP');
  }
});

test('un enlace con ?moneda= o la cookie anterior no eligen por la persona', async ({
  page,
  context,
}) => {
  await context.addCookies([{ name: 'nv_moneda', value: 'EUR', domain: 'localhost', path: '/' }]);
  await page.setExtraHTTPHeaders({ 'cf-ipcountry': 'PE' });
  await page.goto('/catalogo?moneda=EUR');
  await expect(page).toHaveURL(/\/catalogo$/);
  await esperarMoneda(page, 'PEN');
  const nombres = (await context.cookies()).map((c) => c.name);
  expect(nombres).not.toContain('nv_moneda');
  expect(nombres).not.toContain('nv_moneda_elegida');
});

test('con sesión: ver planes no fija una moneda; elegirla la guarda en el perfil', async ({
  page,
  context,
  browser,
}) => {
  await page.setExtraHTTPHeaders({ 'cf-ipcountry': 'PE' });
  await ingresar(page, 'cliente@nv.test');
  await expect(page).toHaveURL(/\/cuenta$/);
  try {
    await page.goto('/cuenta/planes');
    await page.waitForLoadState('networkidle');
    const selector = page.getByRole('navigation', { name: 'Moneda' });
    await expect(selector.locator('[aria-current=true]')).toHaveText('PEN');
    expect(await elegida(context)).toBeUndefined();

    await selector.getByRole('link', { name: 'ARS' }).click();
    await expect(selector.locator('[aria-current=true]')).toHaveText('ARS');
    await page.goto('/catalogo');
    await esperarMoneda(page, 'ARS');

    // Otro equipo, sin cookies y desde otro país: manda la del perfil.
    const otro = await browser.newContext({ extraHTTPHeaders: { 'cf-ipcountry': 'VE' } });
    const telefono = await otro.newPage();
    await ingresar(telefono, 'cliente@nv.test');
    await expect(telefono).toHaveURL(/\/cuenta$/);
    await telefono.goto('/catalogo');
    await esperarMoneda(telefono, 'ARS');
    await otro.close();
  } finally {
    ejecutarSql(`UPDATE usuarios SET moneda_tienda = NULL WHERE correo = 'cliente@nv.test';`);
  }
});
