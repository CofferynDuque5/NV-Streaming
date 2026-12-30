import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AlmacenService } from '../../src/almacen/almacen.service.js';
import { DepositoLocal } from '../../src/almacen/deposito-local.js';
import { SEGUNDOS_URL_FIRMADA } from '../../src/almacen/deposito-s3.js';
import { cargarEntorno } from '../../src/config/entorno.js';

const SECRETO = 'clave-secreta-de-prueba';

/** Servidor S3 mínimo: PUT, GET y HEAD con el bucket en la ruta. */
const objetos = new Map<string, { contenido: Buffer; tipo: string }>();
let firmas: string[] = [];
let caido = false;
let servidor: Server;
let endpoint = '';
let raiz = '';

beforeAll(async () => {
  servidor = createServer((req, res) => {
    const trozos: Buffer[] = [];
    req.on('data', (t: Buffer) => trozos.push(t));
    req.on('end', () => {
      const clave = new URL(req.url ?? '/', 'http://x').pathname;
      firmas.push(req.headers.authorization ?? '');
      if (caido) return res.writeHead(403).end();
      if (req.method === 'PUT') {
        const tipo = req.headers['content-type'] ?? '';
        objetos.set(clave, { contenido: Buffer.concat(trozos), tipo });
        return res.writeHead(200).end();
      }
      const objeto = objetos.get(clave);
      if (!objeto) {
        const xml = '<Error><Code>NoSuchKey</Code></Error>';
        return res
          .writeHead(404, { 'content-type': 'application/xml' })
          .end(req.method === 'HEAD' ? undefined : xml);
      }
      res.writeHead(200, { 'content-type': objeto.tipo });
      return res.end(req.method === 'HEAD' ? undefined : objeto.contenido);
    });
  });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  endpoint = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  raiz = await mkdtemp(join(tmpdir(), 'nv-almacen-s3-'));
});
afterAll(async () => {
  await new Promise((r) => servidor.close(r));
  await rm(raiz, { recursive: true, force: true });
});
beforeEach(() => {
  objetos.clear();
  firmas = [];
  caido = false;
});

const variables = (extra: Record<string, string> = {}) => ({
  DATABASE_URL: 'postgresql://nv:nv_local_dev@localhost:5432/nv',
  WEB_ORIGEN: 'http://localhost:3000',
  CLAVE_CIFRADO: Buffer.alloc(32, 1).toString('base64'),
  ALMACEN_DIR: raiz,
  ...extra,
});
const almacenS3 = () =>
  new AlmacenService(
    cargarEntorno(
      variables({
        ALMACEN_PROVEEDOR: 's3',
        ALMACEN_S3_ENDPOINT: endpoint,
        ALMACEN_S3_BUCKET: 'privado',
        ALMACEN_S3_CLAVE_ID: 'id',
        ALMACEN_S3_CLAVE_SECRETA: SECRETO,
      }),
    ),
  );
const comprobante = (clave: string) => ({
  clave,
  tipoMime: 'image/png',
  nombreOriginal: 'pago ñ.png',
});

describe('almacén en un servicio compatible con S3', () => {
  it('guarda en el bucket con petición firmada y lo lee de vuelta', async () => {
    const almacen = almacenS3();
    const clave = await almacen.guardarWhatsApp(Buffer.from('hola'));
    expect([...objetos.keys()]).toEqual([`/privado/${clave}`]);
    expect(firmas[0]).toMatch(/^AWS4-HMAC-SHA256 Credential=id\//);
    expect((await almacen.leer({ clave })).toString()).toBe('hola');
  });

  it('entrega comprobantes con un enlace firmado que caduca y no lleva el secreto', async () => {
    const almacen = almacenS3();
    const clave = await almacen.guardarWhatsApp(Buffer.from('hola'));
    const entrega = await almacen.entregar(comprobante(clave));
    if (!('url' in entrega)) throw new Error('Se esperaba un enlace');
    const url = new URL(entrega.url);
    expect(url.pathname).toBe(`/privado/${clave}`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe(String(SEGUNDOS_URL_FIRMADA));
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get('response-content-type')).toBe('image/png');
    expect(entrega.url).not.toContain(SECRETO);
  });

  it('lo que ya estaba en disco se sigue leyendo; lo que no existe da 404', async () => {
    const almacen = almacenS3();
    const clave = `comprobantes/${randomUUID()}`;
    await new DepositoLocal(raiz).escribir(clave, Buffer.from('antiguo'));
    expect((await almacen.leer({ clave })).toString()).toBe('antiguo');
    expect(await almacen.entregar(comprobante(clave))).toEqual({
      contenido: Buffer.from('antiguo'),
    });
    const otra = { clave: `comprobantes/${randomUUID()}` };
    await expect(almacen.leer(otra)).rejects.toMatchObject({ codigo: 'NO_ENCONTRADO' });
    await expect(almacen.leer({ clave: '../../etc/passwd' })).rejects.toMatchObject({
      codigo: 'NO_ENCONTRADO',
    });
  });

  it('si el servicio falla, avisa con 503 en vez de decir que no existe', async () => {
    const almacen = almacenS3();
    caido = true;
    await expect(almacen.leer({ clave: `medios/${randomUUID()}` })).rejects.toMatchObject({
      codigo: 'ALMACEN_NO_DISPONIBLE',
    });
  });

  it('por defecto es el disco, y S3 a medio configurar no arranca', async () => {
    const local = new AlmacenService(cargarEntorno(variables()));
    const clave = await local.guardarWhatsApp(Buffer.from('disco'));
    expect(objetos.size).toBe(0);
    expect(await local.entregar(comprobante(clave))).toEqual({ contenido: Buffer.from('disco') });
    expect(() => cargarEntorno(variables({ ALMACEN_PROVEEDOR: 's3' }))).toThrow(
      /ALMACEN_S3_ENDPOINT/,
    );
  });
});
