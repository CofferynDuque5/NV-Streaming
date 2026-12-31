import { EventEmitter } from 'node:events';
import type { PrismaClient } from '@nv/db';
import type * as Baileys from 'baileys';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cifrador } from '../../src/comun/cripto.js';
import type { Entorno } from '../../src/config/entorno.js';

const { makeWASocket, fetchLatestWaWebVersion } = vi.hoisted(() => ({
  makeWASocket: vi.fn(),
  fetchLatestWaWebVersion: vi.fn(),
}));
vi.mock('baileys', async (original) => ({
  ...(await original<typeof Baileys>()),
  makeWASocket,
  fetchLatestWaWebVersion,
}));

const { WhatsAppQrService } = await import('../../src/soporte/whatsapp-qr.service.js');

type Creds = { me?: { id: string } };
interface SocketFalso {
  ev: EventEmitter;
  creds: Creds;
  version?: number[];
}

/** Lo que hace WhatsApp con cada conexión nueva, en orden; la última se repite. */
let guion: ((s: SocketFalso) => void)[] = [];
let sockets: SocketFalso[] = [];
let filas: Map<string, string>;

const cerrar = (codigo: number) => (s: SocketFalso) =>
  s.ev.emit('connection.update', {
    connection: 'close',
    lastDisconnect: { error: { output: { statusCode: codigo } } },
  });
const darQr = (s: SocketFalso) => s.ev.emit('connection.update', { qr: 'codigo-de-prueba' });

function crear() {
  const sesionWhatsApp = {
    findUnique: async ({ where }: { where: { clave: string } }) => {
      const valor = filas.get(where.clave);
      return valor ? { clave: where.clave, valor } : null;
    },
    upsert: async ({ create }: { create: { clave: string; valor: string } }) => {
      filas.set(create.clave, create.valor);
    },
    deleteMany: async ({ where }: { where?: { clave?: string } }) => {
      if (where?.clave) filas.delete(where.clave);
      else filas.clear();
    },
  };
  return new WhatsAppQrService(
    { sesionWhatsApp } as unknown as PrismaClient,
    new Cifrador(Buffer.alloc(32, 7)),
    { NODE_ENV: 'production', WHATSAPP_QR_EN_ESTE_PROCESO: true } as Entorno,
  );
}

async function vincular(servicio: InstanceType<typeof WhatsAppQrService>) {
  const pedido = servicio.vincular();
  await vi.advanceTimersByTimeAsync(21_000);
  return pedido;
}

beforeEach(() => {
  vi.useFakeTimers();
  guion = [];
  sockets = [];
  filas = new Map();
  fetchLatestWaWebVersion.mockReset().mockResolvedValue({
    version: [2, 3000, 1_999_999_999],
    isLatest: true,
  });
  makeWASocket
    .mockReset()
    .mockImplementation((c: { auth: { creds: Creds }; version?: number[] }) => {
      const s: SocketFalso & { end: () => void } = {
        ev: new EventEmitter(),
        creds: c.auth.creds,
        end: () => undefined,
        ...(c.version ? { version: c.version } : {}),
      };
      const paso = guion[Math.min(sockets.length, guion.length - 1)];
      sockets.push(s);
      setTimeout(() => paso?.(s), 100);
      return s;
    });
});
afterEach(() => vi.useRealTimers());

describe('conexión del número de WhatsApp por QR', () => {
  it('se presenta con la versión vigente y devuelve el código QR', async () => {
    guion = [darQr];
    const v = await vincular(crear());
    expect(v.estado).toBe('esperando_qr');
    expect(v.qr).toMatch(/^data:image\/png/);
    expect(sockets[0]!.version).toEqual([2, 3000, 1_999_999_999]);
  });

  it('usa la versión incluida si no se puede consultar la vigente', async () => {
    fetchLatestWaWebVersion.mockResolvedValue({ version: [2, 3000, 1], isLatest: false });
    guion = [darQr];
    expect((await vincular(crear())).estado).toBe('esperando_qr');
    expect(sockets[0]!.version).toBeUndefined();
  });

  it('tras un 405 vuelve a consultar la versión y muestra el QR', async () => {
    guion = [cerrar(405), darQr];
    expect((await vincular(crear())).estado).toBe('esperando_qr');
    expect(fetchLatestWaWebVersion).toHaveBeenCalledTimes(2);
  });

  it('si WhatsApp siempre rechaza, para y dice el motivo en vez de reintentar sin fin', async () => {
    guion = [cerrar(405)];
    const servicio = crear();
    const v = await vincular(servicio);
    expect(v.estado).toBe('desvinculado');
    expect(v.error).toContain('405');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(sockets).toHaveLength(3);
  });

  it('sin red no dice que el QR venció', async () => {
    guion = [cerrar(408)];
    const v = await vincular(crear());
    expect(v.error).toContain('salida a internet');
  });

  it('si nadie escanea, avisa que el QR venció', async () => {
    guion = [
      (s) => {
        darQr(s);
        setTimeout(() => cerrar(408)(s), 60_000);
      },
    ];
    const servicio = crear();
    await vincular(servicio);
    await vi.advanceTimersByTimeAsync(60_000);
    const v = await servicio.ver();
    expect(v).toMatchObject({ estado: 'desvinculado', qr: null });
    expect(v.error).toContain('venció');
  });

  it('un número vinculado sigue reintentando, explica el fallo y se recupera', async () => {
    const vinculado = (s: SocketFalso) => {
      s.creds.me = { id: '573000000000:1@s.whatsapp.net' };
      s.ev.emit('creds.update', s.creds);
      cerrar(515)(s);
    };
    const abrir = (s: SocketFalso) => s.ev.emit('connection.update', { connection: 'open' });
    guion = [vinculado, cerrar(408), cerrar(408), cerrar(408), cerrar(408), abrir];
    const servicio = crear();
    await vincular(servicio);
    expect(await servicio.ver()).toMatchObject({ estado: 'conectando' });
    expect((await servicio.ver()).error).toContain('408');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await servicio.ver()).toMatchObject({ estado: 'conectado', error: null });
  });

  it('«Vincular de nuevo» descarta la sesión vieja y lo que ella intente guardar', async () => {
    guion = [
      (s) => {
        s.creds.me = { id: '573000000000:1@s.whatsapp.net' };
        s.ev.emit('creds.update', s.creds);
        cerrar(503)(s);
      },
      () => undefined,
      darQr,
    ];
    const servicio = crear();
    await vincular(servicio);
    expect(filas.has('creds')).toBe(true);
    const v = await vincular(servicio);
    expect(v.estado).toBe('esperando_qr');
    expect(sockets.at(-1)!.creds.me).toBeUndefined();
    sockets[0]!.ev.emit('creds.update', sockets[0]!.creds);
    await vi.advanceTimersByTimeAsync(10);
    expect(filas.has('creds')).toBe(false);
  });
});
