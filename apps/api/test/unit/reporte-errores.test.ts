import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { crearSobre, crearTope, limpiarRutaError, limpiarTextoError } from '@nv/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { iniciarReporte, reportarError } from '../../src/comun/reporte.js';
import { cargarEntorno } from '../../src/config/entorno.js';

const recibidos: { ruta: string; auth: string; cuerpo: string }[] = [];
let servidor: Server;
let puerto = 0;

beforeAll(async () => {
  servidor = createServer((req, res) => {
    let cuerpo = '';
    req.on('data', (t) => (cuerpo += String(t)));
    req.on('end', () => {
      recibidos.push({
        ruta: req.url ?? '',
        auth: String(req.headers['x-sentry-auth']),
        cuerpo,
      });
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  puerto = (servidor.address() as AddressInfo).port;
});
afterAll(async () => {
  iniciarReporte({ SENTRY_DSN: '', NODE_ENV: 'test' }, 'api');
  process.removeAllListeners('uncaughtExceptionMonitor');
  await new Promise((r) => servidor.close(r));
});
beforeEach(() => void (recibidos.length = 0));

describe('reporte de errores (Sentry / GlitchTip)', () => {
  it('sin SENTRY_DSN no envía nada', async () => {
    iniciarReporte({ SENTRY_DSN: '', NODE_ENV: 'test' }, 'api');
    await reportarError(new Error('x'));
    expect(recibidos).toHaveLength(0);
  });

  it('con SENTRY_DSN envía el sobre del protocolo, sin datos de clientes', async () => {
    const dsn = `http://clavepublica@127.0.0.1:${puerto}/errores/7`;
    iniciarReporte({ SENTRY_DSN: dsn, NODE_ENV: 'test' }, 'api');
    await reportarError(new TypeError('Falla con ana@correo.com y "Clave Secreta 1"'), {
      ruta: '/api/v1/clientes/0b0e8c1e-1111-4222-8333-444455556666?correo=ana@correo.com',
      idPeticion: 'peticion-1',
    });
    expect(recibidos).toHaveLength(1);
    const [r] = recibidos;
    expect(r!.ruta).toBe('/errores/api/7/envelope/');
    expect(r!.auth).toContain('sentry_key=clavepublica');
    const [, tipo, evento] = r!.cuerpo.split('\n').map((l) => JSON.parse(l));
    expect(tipo).toEqual({ type: 'event' });
    expect(evento).toMatchObject({
      level: 'error',
      environment: 'test',
      transaction: '/api/:id/clientes/:id',
      tags: { parte: 'api', id_peticion: 'peticion-1' },
    });
    expect(evento.event_id).toMatch(/^[0-9a-f]{32}$/);
    const [excepcion] = evento.exception.values;
    expect(excepcion).toMatchObject({
      type: 'TypeError',
      value: 'Falla con [correo] y [texto]',
    });
    expect(excepcion.stacktrace.frames.at(-1).filename).toContain('reporte-errores.test.ts');
    expect(r!.cuerpo).not.toMatch(/ana@|Secreta/);
  });

  it('de los errores de Prisma solo sale el código', async () => {
    const e = Object.assign(new Error('Invalid invocation: { nombre: Ana Pérez }'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
    });
    await reportarError(e);
    expect(recibidos[0]!.cuerpo).toContain('"value":"P2002"');
    expect(recibidos[0]!.cuerpo).not.toContain('Ana');
  });

  it('un servicio caído no hace fallar a quien reporta', async () => {
    iniciarReporte({ SENTRY_DSN: 'http://clave@127.0.0.1:9/1', NODE_ENV: 'test' }, 'api');
    await expect(reportarError(new Error('x'))).resolves.toBeUndefined();
  });

  it('limpia textos y rutas, limita por minuto y rechaza un DSN mal escrito', () => {
    expect(limpiarTextoError('tel 0414-1234567 token abcdefghijklmnopqrstuvwxyz0123')).toBe(
      'tel [número] token [cadena]',
    );
    expect(limpiarRutaError('/mi/pagos/123?x=1')).toBe('/mi/pagos/:id');
    const cupo = crearTope(2);
    expect([cupo(1000), cupo(1001), cupo(1002), cupo(62_000)]).toEqual([true, true, false, true]);
    const datos = [
      { nombre: 'E', mensaje: '' },
      { parte: 'web', entorno: 'test' },
    ] as const;
    expect(crearSobre('no-es-un-dsn', ...datos, 'id', new Date())).toBeNull();
    expect(() =>
      cargarEntorno({
        DATABASE_URL: 'postgresql://nv:nv_local_dev@localhost:5432/nv',
        WEB_ORIGEN: 'http://localhost:3000',
        CLAVE_CIFRADO: Buffer.alloc(32, 1).toString('base64'),
        SENTRY_DSN: 'no-es-un-dsn',
      }),
    ).toThrow(/SENTRY_DSN/);
  });
});
