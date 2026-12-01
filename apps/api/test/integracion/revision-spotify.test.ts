import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptchasSpotify } from '../../src/codigos/captcha-spotify.js';
import { Cifrador } from '../../src/comun/cripto.js';
import { contextoClave } from '../../src/cuentas/cuentas.service.js';
import { LectorImap } from '../../src/codigos/lector-imap.js';
import { RevisionSpotifyService } from '../../src/codigos/revision-spotify.service.js';
import { tunelCasa } from '../../src/robot/salida-robot.js';
import {
  ErrorSpotify,
  type PaginasSpotify,
  RobotSpotify,
} from '../../src/codigos/robot-spotify.js';
import { conectar, type Contexto, crearContexto, limpiar, prepararCatalogo } from './ayudas.js';

let ctx: Contexto;
let robot: RobotSpotify;
let servicio: RevisionSpotifyService;
beforeAll(async () => {
  ctx = await crearContexto();
  robot = ctx.app.get(RobotSpotify);
  servicio = ctx.app.get(RevisionSpotifyService);
  servicio.pausaEntreCuentas = [0, 0];
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await limpiar(ctx.prisma);
  vi.restoreAllMocks();
});

const diag = {
  paso: 'leida',
  url: 'www.spotify.com/account/family/',
  textos: [],
  en: new Date().toISOString(),
};

function paginas(textoCuenta: string, textoFamilia = 'Miembros (4/6)'): PaginasSpotify {
  return {
    textoCuenta,
    textoFamilia,
    miembrosContados: null,
    sesion: '{"cookies":[]}',
    diagnostico: diag,
  };
}

async function escenario() {
  const admin = await conectar(ctx, 'admin');
  const operador = await conectar(ctx, 'operador');
  const catalogo = await prepararCatalogo(admin.n);
  await ctx.prisma.servicio.update({
    where: { id: catalogo.servicioId },
    data: { nombre: 'Spotify Premium Familiar' },
  });
  const crear = async (usuario: string, facturaEn: string) => {
    const r = await operador.n.post('/cuentas', {
      servicioId: catalogo.servicioId,
      usuario,
      clave: 'Clave-Spotify-1',
      perfiles: 6,
      facturaEn,
    });
    expect(r.estado).toBe(201);
    return r.cuerpo.id as string;
  };
  const alDia = await crear('Familia1@ServiciosNat.com', '2026-11-30');
  const fallida = await crear('familia2@serviciosnat.com', '2026-11-28');
  const ajena = await crear('otra@gmail.com', '2026-11-28');
  return { admin: admin.n, operador: operador.n, alDia, fallida, ajena };
}

async function esperarFin() {
  for (let i = 0; i < 100; i++) {
    const n = await ctx.prisma.revisionSpotify.count({
      where: { estado: { in: ['en_cola', 'revisando', 'captcha'] } },
    });
    if (n === 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('La revisión no terminó');
}

describe('revisión de cuentas Spotify', () => {
  it('lista solo las del dominio propio y actualiza la fecha solo si está al día', async () => {
    const e = await escenario();
    const lista = await e.operador.get('/codigos/spotify');
    expect(lista.estado).toBe(200);
    expect(lista.cuerpo.dominio).toBe('serviciosnat.com');
    expect(lista.cuerpo.cuentas.map((c: { cuentaId: string }) => c.cuentaId).sort()).toEqual(
      [e.alDia, e.fallida].sort(),
    );
    expect(JSON.stringify(lista.cuerpo)).not.toContain('familia1@');

    // El operador ve, pero solo quien configura códigos puede revisar.
    expect((await e.operador.post('/codigos/spotify/revisar', {})).estado).toBe(403);

    vi.spyOn(robot, 'revisar').mockImplementation(async (p) => {
      if (p.correo.toLowerCase().startsWith('familia1')) {
        return paginas(
          'Premium Familiar\nTu próxima factura es de US$ 10,99 y se cobrará el 5/12/26.',
        );
      }
      return paginas('Premium Familiar\nNo pudimos procesar tu pago.\nTu próxima factura: 1/12/26');
    });
    const r = await e.admin.post('/codigos/spotify/revisar', {});
    expect(r.estado).toBe(202);
    await esperarFin();
    expect(robot.revisar).toHaveBeenCalledTimes(2);

    const cuentaAlDia = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.alDia },
    });
    expect(cuentaAlDia.facturaEn?.toISOString().slice(0, 10)).toBe('2026-12-05');
    const cuentaFallida = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.fallida },
    });
    expect(cuentaFallida.facturaEn?.toISOString().slice(0, 10)).toBe('2026-11-28');
    // Solo cambia la fecha: el estado de la cuenta queda igual.
    expect(cuentaFallida.estado).toBe('activa');

    const despues = await e.operador.get('/codigos/spotify');
    const por = Object.fromEntries(
      despues.cuerpo.cuentas.map((c: { cuentaId: string }) => [c.cuentaId, c]),
    );
    expect(por[e.alDia].revision).toMatchObject({
      estado: 'lista',
      situacion: 'al_dia',
      vencimiento: '2026-12-05',
      cuposUsados: 4,
      cuposTotal: 6,
      fechaAplicada: true,
      fechaAnterior: '2026-11-30',
    });
    expect(por[e.fallida].revision).toMatchObject({
      estado: 'lista',
      situacion: 'pago_fallido',
      fechaAplicada: false,
    });
    const sesion = await ctx.prisma.revisionSpotify.findUniqueOrThrow({
      where: { cuentaId: e.alDia },
    });
    expect(sesion.sesionCifrada).not.toContain('cookies');
    const audit = await ctx.prisma.auditoria.findFirst({
      where: { accion: 'cuenta.vencimiento_spotify', entidadId: e.alDia },
    });
    expect(audit).not.toBeNull();
  });

  it('revisa solo las elegidas y un captcha detiene la cola', async () => {
    const e = await escenario();
    vi.spyOn(robot, 'revisar').mockRejectedValue(
      new ErrorSpotify('CAPTCHA', 'Spotify pidió un captcha.'),
    );
    await e.admin.post('/codigos/spotify/revisar', { cuentaIds: [e.alDia, e.fallida, e.ajena] });
    await esperarFin();
    // La ajena (otro dominio) no se revisa; tras el captcha la otra no se intenta.
    expect(robot.revisar).toHaveBeenCalledTimes(1);
    const filas = await ctx.prisma.revisionSpotify.findMany();
    expect(filas).toHaveLength(2);
    expect(filas.every((f) => f.estado === 'error')).toBe(true);
    const c = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(c.facturaEn?.toISOString().slice(0, 10)).toBe('2026-11-30');
  });

  it('captcha a mano: el panel ve la página, le manda clics y el robot sigue', async () => {
    const e = await escenario();
    const captchas = ctx.app.get(CaptchasSpotify);
    captchas.vigilancia = 50;
    // Página falsa: muestra captcha hasta que alguien hace clic en (100, 200).
    let url = 'https://challenge.spotify.com/c/123';
    const clics: [number, number][] = [];
    const escrito: string[] = [];
    const pagina = {
      url: () => url,
      isClosed: () => false,
      viewportSize: () => ({ width: 1366, height: 768 }),
      screenshot: async () => Buffer.from('imagen'),
      locator: () => ({ count: async () => 0, innerText: async () => '' }),
      mouse: {
        click: async (x: number, y: number) => {
          clics.push([x, y]);
          if (x === 100 && y === 200) url = 'https://accounts.spotify.com/es/login';
        },
        wheel: async () => undefined,
      },
      keyboard: {
        type: async (t: string) => void escrito.push(t),
        press: async (t: string) => void escrito.push(`[${t}]`),
      },
    };
    let resuelto: boolean | null = null;
    vi.spyOn(robot, 'revisar').mockImplementation(async (p) => {
      resuelto = await p.resolverCaptcha!(pagina as never);
      return paginas('Premium Familiar\nTu próximo pago es el 15/12/26');
    });
    const sin = await e.admin.get(`/codigos/spotify/${e.alDia}/captcha`);
    expect(sin.estado).toBe(404);
    // La web reconoce este código para dejar de pedir la imagen.
    expect(sin.cuerpo.error.codigo).toBe('SIN_CAPTCHA');
    await e.admin.post('/codigos/spotify/revisar', { cuentaIds: [e.alDia] });
    for (let i = 0; i < 100 && !captchas.hay(e.alDia); i++)
      await new Promise((r) => setTimeout(r, 20));

    const lista = await e.admin.get('/codigos/spotify');
    const fila = lista.cuerpo.cuentas.find((c: { cuentaId: string }) => c.cuentaId === e.alDia);
    expect(fila.revision.estado).toBe('captcha');
    // Solo quien configura los códigos puede verlo y tocarlo.
    expect((await e.operador.get(`/codigos/spotify/${e.alDia}/captcha`)).estado).toBe(403);
    expect(
      (await e.operador.post(`/codigos/spotify/${e.alDia}/captcha/clic`, { x: 1, y: 1 })).estado,
    ).toBe(403);
    const vista = await e.admin.get(`/codigos/spotify/${e.alDia}/captcha`);
    expect(vista.estado).toBe(200);
    expect(vista.cuerpo.imagen).toBe(
      `data:image/jpeg;base64,${Buffer.from('imagen').toString('base64')}`,
    );
    expect(vista.cuerpo.ancho).toBe(1366);
    expect((await e.admin.post(`/codigos/spotify/${e.alDia}/captcha/teclas`, {})).estado).toBe(400);
    await e.admin.post(`/codigos/spotify/${e.alDia}/captcha/teclas`, {
      texto: 'abc',
      tecla: 'Enter',
    });
    expect(escrito).toEqual(['abc', '[Enter]']);
    // Un clic fuera de lugar no resuelve; el bueno sí.
    await e.admin.post(`/codigos/spotify/${e.alDia}/captcha/clic`, { x: 5, y: 5 });
    expect(captchas.hay(e.alDia)).toBe(true);
    await e.admin.post(`/codigos/spotify/${e.alDia}/captcha/clic`, { x: 100, y: 200 });
    await esperarFin();
    expect(clics).toEqual([
      [5, 5],
      [100, 200],
    ]);
    expect(resuelto).toBe(true);
    const r = await ctx.prisma.revisionSpotify.findUniqueOrThrow({ where: { cuentaId: e.alDia } });
    expect(r.estado).toBe('lista');
    expect((await e.admin.get(`/codigos/spotify/${e.alDia}/captcha`)).estado).toBe(404);
    const audit = await ctx.prisma.auditoria.findFirstOrThrow({
      where: { accion: 'spotify.captcha_resuelto' },
    });
    expect(audit.entidadId).toBe(e.alDia);
  });

  it('pegar la sesión: se guarda cifrada y el robot la usa sin pedir código', async () => {
    const e = await escenario();
    const spDc = 'AQ' + 'x'.repeat(120);
    // El operador no puede; una cuenta de otro dominio tampoco.
    expect((await e.operador.post(`/codigos/spotify/${e.alDia}/sesion`, { spDc })).estado).toBe(
      403,
    );
    expect((await e.admin.post(`/codigos/spotify/${e.ajena}/sesion`, { spDc })).estado).toBe(404);
    expect(
      (await e.admin.post(`/codigos/spotify/${e.alDia}/sesion`, { spDc: 'corto' })).estado,
    ).toBe(400);
    const r = await e.admin.post(`/codigos/spotify/${e.alDia}/sesion`, { spDc: `sp_dc=${spDc}` });
    expect(r.estado).toBe(200);
    const fila = r.cuerpo.cuentas.find((c: { cuentaId: string }) => c.cuentaId === e.alDia);
    expect(fila.conSesion).toBe(true);
    expect(fila.revision.estado).toBe('pendiente');
    const guardada = await ctx.prisma.revisionSpotify.findUniqueOrThrow({
      where: { cuentaId: e.alDia },
    });
    expect(guardada.sesionCifrada).not.toContain(spDc);
    // Ni la auditoría guarda la cookie.
    const audit = await ctx.prisma.auditoria.findFirstOrThrow({
      where: { accion: 'spotify.sesion_pegada' },
    });
    expect(JSON.stringify(audit)).not.toContain(spDc);

    let recibida: string | null = null;
    vi.spyOn(robot, 'revisar').mockImplementation(async (p) => {
      recibida = p.sesion;
      return paginas('Premium Familiar\nTu próximo pago es el 15/12/26');
    });
    await e.admin.post('/codigos/spotify/revisar', { cuentaIds: [e.alDia] });
    await esperarFin();
    expect(recibida).toContain(spDc);
    expect(recibida).toContain('.spotify.com');
  });

  it('proxy desde el panel: se guarda cifrado, nunca se muestra y el robot lo usa', async () => {
    const e = await escenario();
    const clave = 'ClaveDelProxy-9876';
    const direccion = `gw.dataimpulse.com:10000:miusuario:${clave}`;
    // Sin proxy guardado ni en el servidor.
    const antes = await e.admin.get('/codigos/spotify/proxy');
    expect(antes.cuerpo.origen).toBeNull();
    // El operador no puede ni verlo ni cambiarlo.
    expect((await e.operador.get('/codigos/spotify/proxy')).estado).toBe(403);
    expect((await e.operador.put('/codigos/spotify/proxy', { proxy: direccion })).estado).toBe(403);
    expect((await e.admin.put('/codigos/spotify/proxy', { pais: 'in' })).estado).toBe(409);
    expect((await e.admin.put('/codigos/spotify/proxy', { proxy: 'host:abc:u:p' })).estado).toBe(
      409,
    );
    expect(
      (await e.admin.put('/codigos/spotify/proxy', { proxy: direccion, pais: 'india' })).estado,
    ).toBe(400);

    const r = await e.admin.put('/codigos/spotify/proxy', { proxy: direccion, pais: 'IN' });
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toMatchObject({
      origen: 'panel',
      pista: 'gw.dataimpulse.com:10000 · miu•••',
      pais: 'in',
    });
    expect(JSON.stringify(r.cuerpo)).not.toContain(clave);
    const fila = await ctx.prisma.configSpotify.findUniqueOrThrow({ where: { id: 1 } });
    expect(fila.proxyCifrado).not.toContain(clave);
    const audit = await ctx.prisma.auditoria.findFirstOrThrow({
      where: { accion: 'spotify.proxy_guardado' },
    });
    expect(JSON.stringify(audit)).not.toContain(clave);

    // Cambiar solo el país conserva la dirección.
    expect((await e.admin.put('/codigos/spotify/proxy', { pais: 've' })).cuerpo.pais).toBe('ve');

    let entorno: NodeJS.ProcessEnv | undefined;
    vi.spyOn(robot, 'revisar').mockImplementation(async (p) => {
      entorno = p.entorno;
      return paginas('Premium Familiar\nTu próximo pago es el 15/12/26');
    });
    await e.admin.post('/codigos/spotify/revisar', { cuentaIds: [e.alDia] });
    await esperarFin();
    expect(entorno).toEqual({
      SPOTIFY_PROXY: direccion,
      SPOTIFY_PROXY_PAIS: 've',
      ROBOT_SALIDA: 'proxy',
    });

    // Con «Mi internet» sale por el túnel, sin el proxy guardado; «Servidor» sin proxy.
    expect((await e.admin.put('/codigos/spotify/salida', { salida: 'casa' })).cuerpo.salida).toBe(
      'casa',
    );
    await e.admin.post('/codigos/spotify/revisar', { cuentaIds: [e.alDia] });
    await esperarFin();
    expect(entorno).toMatchObject({ SPOTIFY_PROXY: tunelCasa(), ROBOT_SALIDA: 'casa' });
    await e.admin.put('/codigos/spotify/salida', { salida: 'proxy' });

    // Probar: dice la IP sin entrar a Spotify; un fallo no deja ver la dirección.
    vi.spyOn(robot, 'probarProxy').mockResolvedValueOnce({ ip: '1.2.3.4', pais: 've' });
    const ok = await e.admin.post('/codigos/spotify/proxy/probar');
    expect(ok.cuerpo).toEqual({ ok: true, ip: '1.2.3.4', pais: 've', error: null });
    vi.spyOn(robot, 'probarProxy').mockRejectedValueOnce(new Error(`fallo ${direccion}`));
    const mal = await e.admin.post('/codigos/spotify/proxy/probar');
    expect(mal.cuerpo.ok).toBe(false);
    expect(JSON.stringify(mal.cuerpo)).not.toContain(clave);

    // Quitar vuelve a «sin proxy».
    const quitado = await e.admin.delete('/codigos/spotify/proxy');
    expect(quitado.cuerpo.origen).toBeNull();
  });

  it('con un captcha, las que tienen sesión guardada siguen', async () => {
    const e = await escenario();
    await e.admin.post(`/codigos/spotify/${e.fallida}/sesion`, { spDc: 'AQ' + 'y'.repeat(120) });
    const espia = vi.spyOn(robot, 'revisar').mockImplementation(async (p) => {
      if (!p.sesion) throw new ErrorSpotify('CAPTCHA', 'Spotify pidió un captcha.');
      return paginas('Premium Familiar\nTu próximo pago es el 15/12/26');
    });
    await e.admin.post('/codigos/spotify/revisar', { cuentaIds: [e.alDia, e.fallida] });
    await esperarFin();
    expect(espia).toHaveBeenCalledTimes(2);
    const f = await ctx.prisma.revisionSpotify.findUniqueOrThrow({
      where: { cuentaId: e.fallida },
    });
    expect(f.estado).toBe('lista');
  });

  it('busca el código de Spotify en los buzones', async () => {
    const e = await escenario();
    await e.admin.post('/codigos/buzones', {
      nombre: 'Códigos',
      host: 'mail.serviciosnat.com',
      usuario: 'nathanstreamingcodigos@serviciosnat.com',
      clave: 'clave-de-aplicacion-16',
    });
    const lector = ctx.app.get(LectorImap);
    vi.spyOn(lector, 'buscar').mockResolvedValue([
      {
        asunto: 'Tu código de Spotify',
        de: 'Spotify <no-reply@alerts.spotify.com>',
        fecha: new Date(),
        texto: 'Ingresa este código\n104582',
        html: null,
      },
      {
        asunto: 'Novedades',
        de: 'Spotify <no-reply@spotify.com>',
        fecha: new Date(),
        texto: '999999',
        html: null,
      },
    ]);
    let codigo: string | null = null;
    vi.spyOn(robot, 'revisar').mockImplementation(async (p) => {
      codigo = await p.pedirCodigo(new Date(Date.now() - 60_000));
      return paginas('Premium Familiar\nSe renovará el 15 de diciembre de 2026');
    });
    await e.admin.post('/codigos/spotify/revisar', { cuentaIds: [e.alDia] });
    await esperarFin();
    expect(codigo).toBe('104582');
    expect(lector.buscar).toHaveBeenCalledWith(
      expect.anything(),
      'familia1@serviciosnat.com',
      expect.any(Date),
    );
  });
});

async function esperarAccion() {
  for (let i = 0; i < 100; i++) {
    const n = await ctx.prisma.accionSpotify.count({
      where: { estado: { in: ['en_cola', 'haciendo', 'captcha'] } },
    });
    if (n === 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('La acción no terminó');
}

describe('acciones del robot en cuentas Spotify', () => {
  it('permisos, dominio y validación', async () => {
    const e = await escenario();
    const espia = vi.spyOn(robot, 'accion');
    expect(
      (await e.operador.post(`/codigos/spotify/${e.alDia}/accion`, { tipo: 'quitar_apps' })).estado,
    ).toBe(403);
    expect(
      (await e.admin.post(`/codigos/spotify/${e.ajena}/accion`, { tipo: 'quitar_apps' })).estado,
    ).toBe(404);
    expect(
      (await e.admin.post(`/codigos/spotify/${e.alDia}/accion`, { tipo: 'cambiar_clave' })).estado,
    ).toBe(400);
    expect(
      (
        await e.admin.post(`/codigos/spotify/${e.alDia}/accion`, {
          tipo: 'cambiar_clave',
          claveNueva: 'corta',
        })
      ).estado,
    ).toBe(400);
    expect(espia).not.toHaveBeenCalled();
  });

  it('cerrar sesiones: borra la sesión guardada y no deja hacer otra a la vez', async () => {
    const e = await escenario();
    await e.admin.post(`/codigos/spotify/${e.alDia}/sesion`, { spDc: 'AQ' + 'x'.repeat(120) });
    let soltar!: () => void;
    const espera = new Promise<void>((r) => (soltar = r));
    vi.spyOn(robot, 'accion').mockImplementation(async (_p, a) => {
      expect(a.tipo).toBe('cerrar_sesiones');
      await espera;
      return {
        mensaje: 'Se cerró la sesión en todos los dispositivos.',
        confirmada: true,
        sesion: null,
        diagnostico: diag,
      };
    });
    const r = await e.admin.post(`/codigos/spotify/${e.alDia}/accion`, {
      tipo: 'cerrar_sesiones',
    });
    expect(r.estado).toBe(202);
    // Ocupada: ni otra acción ni revisarla.
    const otra = await e.admin.post(`/codigos/spotify/${e.alDia}/accion`, { tipo: 'quitar_apps' });
    expect(otra.estado).toBe(409);
    expect(otra.cuerpo.error.codigo).toBe('CUENTA_OCUPADA');
    soltar();
    await esperarAccion();
    const lista = await e.admin.get('/codigos/spotify');
    const fila = lista.cuerpo.cuentas.find((c: { cuentaId: string }) => c.cuentaId === e.alDia);
    expect(fila.conSesion).toBe(false);
    expect(fila.accion).toMatchObject({ tipo: 'cerrar_sesiones', estado: 'lista' });
    const audit = await ctx.prisma.auditoria.findFirstOrThrow({
      where: { accion: 'spotify.accion_hecha' },
    });
    expect(audit).toBeTruthy();
  });

  it('cambiar la clave: se guarda cifrada, avisa a los clientes y nunca queda a la vista', async () => {
    const e = await escenario();
    const nueva = 'Nueva-Clave-Spotify-77';
    let recibida: unknown = null;
    vi.spyOn(robot, 'accion').mockImplementation(async (_p, a) => {
      recibida = a;
      return {
        mensaje: 'Se cambió la contraseña en Spotify.',
        confirmada: true,
        sesion: '{"cookies":[]}',
        diagnostico: diag,
      };
    });
    const r = await e.admin.post(`/codigos/spotify/${e.alDia}/accion`, {
      tipo: 'cambiar_clave',
      claveNueva: nueva,
    });
    expect(r.estado).toBe(202);
    expect(JSON.stringify(r.cuerpo)).not.toContain(nueva);
    await esperarAccion();
    expect(recibida).toMatchObject({
      tipo: 'cambiar_clave',
      claveActual: 'Clave-Spotify-1',
      claveNueva: nueva,
    });
    const cuenta = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(cuenta.claveCifrada).not.toContain(nueva);
    const cifrador = ctx.app.get(Cifrador);
    expect(cifrador.descifrar(cuenta.claveCifrada!, contextoClave(e.alDia))).toBe(nueva);
    const accion = await ctx.prisma.accionSpotify.findFirstOrThrow({
      where: { cuentaId: e.alDia },
    });
    expect(accion.estado).toBe('lista');
    expect(accion.claveNuevaCifrada).toBeNull();
    const audits = await ctx.prisma.auditoria.findMany({
      where: { accion: { startsWith: 'spotify.' } },
    });
    const todo =
      JSON.stringify(audits) +
      JSON.stringify(
        await ctx.prisma.auditoria.findMany({
          where: { accion: 'cuenta_servicio.clave_spotify' },
        }),
      );
    expect(todo).toContain('cambiar_clave');
    expect(todo).not.toContain(nueva);
    expect(todo).not.toContain('Clave-Spotify-1');
    const lista = await e.admin.get('/codigos/spotify');
    expect(JSON.stringify(lista.cuerpo)).not.toContain(nueva);
  });

  it('cambio sin confirmar: no toca la clave hasta «Usar la clave nueva»', async () => {
    const e = await escenario();
    const nueva = 'Otra-Clave-Spotify-88';
    vi.spyOn(robot, 'accion').mockResolvedValue({
      mensaje: 'Spotify no mostró la confirmación.',
      confirmada: false,
      sesion: null,
      diagnostico: diag,
    });
    await e.admin.post(`/codigos/spotify/${e.alDia}/accion`, {
      tipo: 'cambiar_clave',
      claveNueva: nueva,
    });
    await esperarAccion();
    const cifrador = ctx.app.get(Cifrador);
    const antes = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(cifrador.descifrar(antes.claveCifrada!, contextoClave(e.alDia))).toBe('Clave-Spotify-1');
    const lista = await e.admin.get('/codigos/spotify');
    const fila = lista.cuerpo.cuentas.find((c: { cuentaId: string }) => c.cuentaId === e.alDia);
    expect(fila.accion).toMatchObject({ estado: 'error', claveSinConfirmar: true });
    expect(
      (await e.operador.post(`/codigos/spotify/acciones/${fila.accion.id}/aplicar-clave`)).estado,
    ).toBe(403);
    const ok = await e.admin.post(`/codigos/spotify/acciones/${fila.accion.id}/aplicar-clave`);
    expect(ok.estado).toBe(200);
    const despues = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(cifrador.descifrar(despues.claveCifrada!, contextoClave(e.alDia))).toBe(nueva);
    // Solo una vez.
    expect(
      (await e.admin.post(`/codigos/spotify/acciones/${fila.accion.id}/aplicar-clave`)).estado,
    ).toBe(404);
  });

  it('si el robot falla, la clave nueva se descarta y la cuenta queda igual', async () => {
    const e = await escenario();
    vi.spyOn(robot, 'accion').mockRejectedValue(
      new ErrorSpotify('ACCION', 'Spotify dijo que la contraseña actual es incorrecta.', diag),
    );
    await e.admin.post(`/codigos/spotify/${e.alDia}/accion`, {
      tipo: 'cambiar_clave',
      claveNueva: 'Clave-Que-Falla-99',
    });
    await esperarAccion();
    const a = await ctx.prisma.accionSpotify.findFirstOrThrow({ where: { cuentaId: e.alDia } });
    expect(a.estado).toBe('error');
    expect(a.claveNuevaCifrada).toBeNull();
    expect(a.resultado).toContain('incorrecta');
  });
});
