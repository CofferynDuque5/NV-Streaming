import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Contexto, crearContexto } from './ayudas.js';

let ctx: Contexto;
beforeAll(async () => {
  ctx = await crearContexto();
});
afterAll(() => ctx.app.close());

async function pais(headers: Record<string, string>, remoteAddress = '172.18.0.5') {
  const r = await ctx.app.inject({ url: '/api/v1/ubicacion/pais', headers, remoteAddress });
  expect(r.statusCode).toBe(200);
  return r.json<{ pais: string | null }>().pais;
}

describe('país de la conexión detrás del proxy', () => {
  it('con Cloudflare usa CF-IPCountry', async () => {
    expect(await pais({ 'cf-ipcountry': 'PE', 'x-real-ip': '80.58.61.250' })).toBe('PE');
  });

  it('sin Cloudflare usa la IP que reenvía Caddy, sin mirar el idioma', async () => {
    const idioma = { 'accept-language': 'es-ES,es;q=0.9' };
    expect(await pais({ ...idioma, 'x-real-ip': '190.43.1.1' })).toBe('PE');
    expect(await pais({ ...idioma, 'x-forwarded-for': '190.43.1.1' })).toBe('PE');
    expect(await pais({ ...idioma, 'cf-ipcountry': 'XX', 'x-real-ip': '190.43.1.1' })).toBe('PE');
  });

  it('con solo IP internas (Docker, localhost) no inventa un país', async () => {
    const idioma = { 'accept-language': 'es-ES,es;q=0.9' };
    expect(await pais(idioma)).toBeNull();
    expect(await pais(idioma, '127.0.0.1')).toBeNull();
    expect(await pais({ ...idioma, 'x-real-ip': '172.18.0.1' })).toBeNull();
  });
});
