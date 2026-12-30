import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { marcarCambioDatos } from '../../src/comun/version-datos.js';
import {
  codigoTotp,
  type Contexto,
  CONTRASENA,
  crearContexto,
  crearUsuario,
  limpiar,
  Navegador,
  ORIGEN,
} from './ayudas.js';

const MINUTO = 60_000;
const HORA = 60 * MINUTO;
const DIA = 24 * HORA;

let ctx: Contexto;
beforeAll(async () => {
  ctx = await crearContexto();
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await limpiar(ctx.prisma);
});

/** Cliente con la sesión iniciada y el id de esa sesión en la base. */
async function entrarCliente() {
  const usuario = await crearUsuario(ctx.prisma);
  const n = new Navegador(ctx.app);
  expect((await n.entrar(usuario.correo)).estado).toBe(200);
  const sesion = await ctx.prisma.sesion.findFirstOrThrow({ where: { usuarioId: usuario.id } });
  return { usuario, n, sesion };
}

/** Simula que pasó el tiempo: atrasa las fechas de la sesión y descarta la copia en memoria. */
async function envejecer(id: string, ms: number) {
  const s = await ctx.prisma.sesion.findUniqueOrThrow({ where: { id } });
  const atras = (f: Date) => new Date(f.getTime() - ms);
  await ctx.prisma.sesion.update({
    where: { id },
    data: {
      creadaEn: atras(s.creadaEn),
      ultimaActividadEn: atras(s.ultimaActividadEn),
      expiraEn: atras(s.expiraEn),
    },
  });
  marcarCambioDatos();
}

/** Petición cruda a la API con una cookie, para ver las cabeceras que devuelve. */
const conCookie = (
  cookie: string,
  cabeceras: Record<string, string> = {},
  remoteAddress?: string,
) =>
  ctx.app.inject({
    method: 'GET',
    url: '/api/v1/auth/sesion',
    headers: { cookie, ...cabeceras },
    ...(remoteAddress ? { remoteAddress } : {}),
  });

describe('la sesión no se cierra sola', () => {
  it('sigue abierta tras una noche sin usarla (antes se cerraba a las 2 horas)', async () => {
    const { n, sesion } = await entrarCliente();
    await envejecer(sesion.id, 10 * HORA);
    expect((await n.get('/auth/sesion')).estado).toBe(200);
  });

  it('usándola cada día sigue abierta (antes se cerraba a las 12 horas aunque se usara)', async () => {
    const { n, sesion } = await entrarCliente();
    for (let dia = 1; dia <= 20; dia += 1) {
      await envejecer(sesion.id, DIA);
      expect((await n.get('/auth/sesion')).estado, `día ${dia}`).toBe(200);
    }
  });

  it('cada uso renueva la última actividad, como mucho una vez por minuto', async () => {
    const { n, sesion } = await entrarCliente();
    const leer = () => ctx.prisma.sesion.findUniqueOrThrow({ where: { id: sesion.id } });

    await n.get('/auth/sesion');
    expect((await leer()).ultimaActividadEn).toEqual(sesion.ultimaActividadEn);

    await envejecer(sesion.id, 2 * HORA);
    const antes = Date.now();
    await n.get('/auth/sesion');
    expect((await leer()).ultimaActividadEn.getTime()).toBeGreaterThanOrEqual(antes);
  });

  it('no depende de la IP ni del navegador (red móvil, actualización del navegador)', async () => {
    const { n } = await entrarCliente();
    const uno = await conCookie(n.cookie!, { 'user-agent': 'Chrome/140.0' }, '10.0.0.1');
    const otro = await conCookie(n.cookie!, { 'user-agent': 'Chrome/141.0' }, '190.75.3.9');
    expect([uno.statusCode, otro.statusCode]).toEqual([200, 200]);
  });

  it('aguanta muchas peticiones a la vez de varias pestañas', async () => {
    const { n, sesion } = await entrarCliente();
    await envejecer(sesion.id, 3 * HORA);
    const respuestas = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        i % 4 === 0 ? n.post('/ruta-que-no-existe') : n.get('/auth/sesion'),
      ),
    );
    expect(respuestas.some((r) => r.estado === 401)).toBe(false);
    expect((await n.get('/auth/sesion')).estado).toBe(200);
  });

  it('si falla anotar la actividad, la petición sigue y la sesión también', async () => {
    const { n, sesion } = await entrarCliente();
    await envejecer(sesion.id, HORA);
    // La base deja leer la sesión pero rechaza actualizarla (bloqueo, solo lectura…).
    await ctx.prisma.$executeRawUnsafe(
      `CREATE FUNCTION falla_prueba() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fallo de prueba'; END $$`,
    );
    await ctx.prisma.$executeRawUnsafe(
      'CREATE TRIGGER falla_prueba BEFORE UPDATE ON sesiones FOR EACH ROW EXECUTE FUNCTION falla_prueba()',
    );
    try {
      expect((await n.get('/auth/sesion')).estado).toBe(200);
    } finally {
      await ctx.prisma.$executeRawUnsafe('DROP TRIGGER falla_prueba ON sesiones');
      await ctx.prisma.$executeRawUnsafe('DROP FUNCTION falla_prueba()');
    }
    expect((await n.get('/auth/sesion')).estado).toBe(200);
  });

  it('una respuesta tardía de la sesión anterior no borra la cookie de la nueva', async () => {
    const admin = await crearUsuario(ctx.prisma, { rol: 'admin' });
    const n = new Navegador(ctx.app);
    await n.entrar(admin.correo);
    const cookieAnterior = n.cookie!;
    const { cuerpo } = await n.post('/cuenta/2fa/iniciar');
    await n.post('/cuenta/2fa/confirmar', { codigo: await codigoTotp(cuerpo.secreto) });
    expect(n.cookie).not.toBe(cookieAnterior);

    // Petición que salió con la cookie de antes de completar los dos pasos.
    const tardia = await conCookie(cookieAnterior);
    expect(tardia.statusCode).toBe(401);
    // El navegador guarda una sola cookie con ese nombre: borrarla aquí cerraría la nueva.
    expect(tardia.headers['set-cookie']).toBeUndefined();
    expect((await n.get('/usuarios')).estado).toBe(200);
  });
});

describe('la sesión sí se cierra cuando debe', () => {
  it('tras 7 días sin usarla', async () => {
    const { n, sesion } = await entrarCliente();
    await envejecer(sesion.id, 7 * DIA + MINUTO);
    expect((await n.get('/auth/sesion')).estado).toBe(401);
  });

  it('a los 30 días de haber entrado, aunque se use a diario', async () => {
    const { n, sesion } = await entrarCliente();
    await envejecer(sesion.id, 30 * DIA + MINUTO);
    await ctx.prisma.sesion.update({
      where: { id: sesion.id },
      data: { ultimaActividadEn: new Date() },
    });
    marcarCambioDatos();
    expect((await n.get('/auth/sesion')).estado).toBe(401);
  });

  it('al pulsar «Cerrar sesión»: solo esa, y borra su cookie', async () => {
    const { usuario, n } = await entrarCliente();
    const otro = new Navegador(ctx.app);
    await otro.entrar(usuario.correo);
    const cookie = n.cookie!;

    const r = await n.post('/auth/cierre-sesion');
    expect(r.estado).toBe(204);
    expect(String(r.cabeceras['set-cookie'])).toMatch(/^nv_sesion=;/);
    expect((await conCookie(cookie)).statusCode).toBe(401);
    expect((await otro.get('/auth/sesion')).estado).toBe(200);
  });

  it('anotar actividad no revive una sesión cerrada a la vez', async () => {
    const { n, sesion } = await entrarCliente();
    await envejecer(sesion.id, HORA);
    await Promise.all([
      n.get('/auth/sesion'),
      n.post('/auth/cierre-sesion'),
      n.get('/auth/sesion'),
    ]);
    const final = await ctx.prisma.sesion.findUniqueOrThrow({ where: { id: sesion.id } });
    expect(final.revocadaEn).not.toBeNull();
  });
});

describe('la cookie detrás de Caddy (HTTPS)', () => {
  let https: Contexto;
  const origen = 'https://tienda.nv.test';
  beforeAll(async () => {
    https = await crearContexto({ WEB_ORIGEN: origen, PROXIES_DE_CONFIANZA: '1' });
  });
  afterAll(async () => {
    await https.app.close();
  });

  it('lleva los atributos correctos y dura lo mismo que la sesión en la base', async () => {
    const usuario = await crearUsuario(ctx.prisma);
    const proxy = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '190.75.3.9' };
    const r = await https.app.inject({
      method: 'POST',
      url: '/api/v1/auth/inicio-sesion',
      headers: { origin: origen, ...proxy },
      payload: { correo: usuario.correo, contrasena: CONTRASENA },
    });
    expect(r.statusCode).toBe(200);
    const partes = String(r.headers['set-cookie']).split('; ');
    expect(partes[0]).toMatch(/^__Host-nv_sesion=.{20,}$/);
    expect(partes).toEqual(
      expect.arrayContaining(['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']),
    );
    expect(partes.some((p) => p.startsWith('Domain='))).toBe(false);

    const maxAge = Number(partes.find((p) => p.startsWith('Max-Age='))?.slice(8));
    const sesion = await ctx.prisma.sesion.findFirstOrThrow({ where: { usuarioId: usuario.id } });
    expect(sesion.ip).toBe('190.75.3.9');
    expect(maxAge).toBe(30 * 24 * 3600);
    // Misma caducidad en el navegador y en la base (sin desfase de zona horaria).
    expect(Math.abs(sesion.expiraEn.getTime() - (Date.now() + maxAge * 1000))).toBeLessThan(10_000);

    // La siguiente petición llega por otro nodo de la red móvil.
    const siguiente = await https.app.inject({
      method: 'GET',
      url: '/api/v1/auth/sesion',
      headers: { cookie: partes[0]!, ...proxy, 'x-forwarded-for': '186.24.8.1' },
    });
    expect(siguiente.statusCode).toBe(200);
  });
});

describe('zona horaria de la base', () => {
  it('la sesión vale igual si la base no trabaja en UTC', async () => {
    const [{ base }] = await ctx.prisma.$queryRawUnsafe<[{ base: string }]>(
      'SELECT current_database()::text AS base',
    );
    await ctx.prisma.$executeRawUnsafe(`ALTER DATABASE "${base}" SET timezone = 'America/Caracas'`);
    let otra: Contexto | null = null;
    try {
      // Conexiones nuevas: toman la zona horaria recién puesta.
      otra = await crearContexto();
      const [{ zona }] = await otra.prisma.$queryRawUnsafe<[{ zona: string }]>(
        "SELECT current_setting('timezone') AS zona",
      );
      expect(zona).toBe('America/Caracas');
      const usuario = await crearUsuario(otra.prisma);
      const n = new Navegador(otra.app, ORIGEN);
      expect((await n.entrar(usuario.correo)).estado).toBe(200);
      expect((await n.get('/auth/sesion')).estado).toBe(200);
      const s = await otra.prisma.sesion.findFirstOrThrow({ where: { usuarioId: usuario.id } });
      expect(Math.abs(s.ultimaActividadEn.getTime() - Date.now())).toBeLessThan(10_000);
    } finally {
      await otra?.app.close();
      await ctx.prisma.$executeRawUnsafe(`ALTER DATABASE "${base}" RESET timezone`);
    }
  });
});
