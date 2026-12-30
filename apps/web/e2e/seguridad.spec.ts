import { expect, test } from '@playwright/test';

/** Nonce de los scripts en la política de contenido de una respuesta. */
const nonceDe = (politica: string | undefined) => politica?.match(/'nonce-([^']+)'/)?.[1];

test('cada página lleva su propio nonce y no permite scripts en línea', async ({ request }) => {
  const [una, otra] = await Promise.all([request.get('/'), request.get('/')]);
  const politica = una.headers()['content-security-policy'];
  const guiones = politica?.split('; ').find((d) => d.startsWith('script-src '));
  expect(guiones).toContain("'nonce-");
  expect(guiones).not.toContain('unsafe-inline');
  expect(guiones).not.toContain('unsafe-eval');
  expect(nonceDe(politica)).not.toBe(nonceDe(otra.headers()['content-security-policy']));

  // Los archivos estáticos no pasan por el proxy: política sin ningún script en línea.
  const estatico = (await request.get('/marca/marca.webp')).headers()['content-security-policy'];
  expect(estatico).toContain("script-src 'self';");
});

test('las páginas funcionan con la política: nada bloqueado y un script ajeno no corre', async ({
  page,
}) => {
  const bloqueos: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) bloqueos.push(m.text());
  });
  for (const ruta of ['/', '/catalogo', '/ingresar', '/registro', '/recuperar', '/no-existe']) {
    await page.goto(ruta);
    await expect(page.locator('h1').first()).toBeVisible();
  }
  expect(bloqueos).toEqual([]);

  await page.evaluate(() => {
    const ajeno = document.createElement('script');
    ajeno.textContent = 'document.documentElement.dataset.ajeno = "1"';
    document.body.append(ajeno);
  });
  await expect(page.locator('html')).not.toHaveAttribute('data-ajeno', '1');
  expect(bloqueos.length).toBeGreaterThan(0);
});
