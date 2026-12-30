import { expect, test } from '@playwright/test';

type Dato = Record<string, unknown> & { '@type': string };

test('el detalle de un servicio describe producto, ofertas y migas para buscadores', async ({
  page,
}) => {
  await page.goto('/catalogo/nv-cine?moneda=USD');
  await expect(page.locator('h1').first()).toBeVisible();
  const bloques = await page.locator('script[type="application/ld+json"]').allTextContents();
  const datos = bloques.map((b) => JSON.parse(b) as Dato);

  const producto = datos.find((d) => d['@type'] === 'Product');
  expect(producto).toMatchObject({ '@context': 'https://schema.org', name: 'NV Cine' });
  const ofertas = producto?.offers as Dato[];
  expect(ofertas.length).toBeGreaterThan(0);
  for (const o of ofertas) {
    expect(o).toMatchObject({ '@type': 'Offer', priceCurrency: 'USD' });
    expect(Number(o.price)).toBeGreaterThan(0);
    expect(o.availability).toMatch(/^https:\/\/schema\.org\/(InStock|OutOfStock)$/);
  }

  const migas = datos.find((d) => d['@type'] === 'BreadcrumbList');
  const pasos = migas?.itemListElement as Dato[];
  expect(pasos.map((p) => p.position)).toEqual(pasos.map((_, i) => i + 1));
  expect(pasos.at(-1)).toMatchObject({ name: 'NV Cine' });
});

test('robots y mapa del sitio: lo público se anuncia y los paneles no', async ({ request }) => {
  const robots = await (await request.get('/robots.txt')).text();
  for (const ruta of ['/admin', '/editor', '/cuenta', '/revendedor/']) {
    expect(robots).toContain(`Disallow: ${ruta}\n`);
  }
  const mapa = await (await request.get('/sitemap.xml')).text();
  expect(mapa).toContain('/catalogo/nv-cine</loc>');
  expect(mapa).toContain('/revendedores/ganancias</loc>');
  expect(mapa).not.toContain('/editor');
  expect(mapa).not.toContain('/admin');
});

test('el editor pide sesión y las páginas que no existen responden 404', async ({ request }) => {
  const editor = await request.get('/editor', { maxRedirects: 0 });
  expect(editor.status()).toBe(307);
  expect(editor.headers().location).toContain('/ingresar?siguiente=%2Feditor');
  for (const ruta of ['/catalogo/no-existe', '/no-existe']) {
    expect((await request.get(ruta)).status()).toBe(404);
  }
});
