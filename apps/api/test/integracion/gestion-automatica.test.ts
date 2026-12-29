import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Cifrador } from '../../src/comun/cripto.js';
import {
  contextoClave,
  contextoClaveMiembro,
  contextoMiembro,
  contextoPin,
} from '../../src/cuentas/cuentas.service.js';
import { conectar, type Contexto, crearContexto, limpiar, prepararCatalogo } from './ayudas.js';

let ctx: Contexto;
let cifrador: Cifrador;
beforeAll(async () => {
  ctx = await crearContexto();
  cifrador = ctx.app.get(Cifrador);
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await limpiar(ctx.prisma);
});

/** Lo que hace NV ACCESS: llama a /api/v1/robot-pc con la llave en la cabecera. */
async function pc(metodo: 'GET' | 'POST', ruta: string, llave: string | null, cuerpo?: unknown) {
  const r = await ctx.app.inject({
    method: metodo,
    url: `/api/v1/robot-pc${ruta}`,
    headers: llave ? { 'x-nv-robot-pc': llave } : {},
    ...(cuerpo === undefined ? {} : { payload: cuerpo as object }),
  });
  return { estado: r.statusCode, cuerpo: r.body ? r.json() : null };
}

type Equipo = Awaited<ReturnType<typeof conectar>>['n'];

/** Vincula una PC desde el panel y devuelve su llave (se ve una sola vez). */
async function vincular(admin: Equipo, nombre: string, programa?: 'nv_access' | 'nv_robot') {
  const v = await admin.post(
    '/gestion-automatica/pcs',
    programa ? { nombre, programa } : { nombre },
  );
  expect(v.estado, JSON.stringify(v.cuerpo)).toBe(201);
  return {
    id: v.cuerpo.id as string,
    llave: v.cuerpo.llave as string,
    programa: v.cuerpo.programa,
  };
}

const SESION = JSON.stringify({ cookies: [{ name: 's', value: 'x' }], origins: [] });
const lectura = (
  situacion: 'al_dia' | 'pago_fallido',
  vencimiento: string,
  perfiles = [
    { nombre: 'Ana', conPin: false },
    { nombre: 'Luis', conPin: false },
  ],
) => ({ situacion, plan: 'Disney+ Premium', vencimiento, perfiles, dispositivos: 2 });

/** NV ACCESS toma la tarea, la «hace» y avisa el resultado. */
async function hacer(
  llave: string,
  resultado: (t: { id: string; correo: string; tipo: string }) => object,
) {
  const t = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
  expect(t).not.toBeNull();
  const fin = await pc('POST', `/tareas/${t.id}/fin`, llave, {
    resultado: { mensaje: 'Listo.', ...resultado(t) },
    sesion: SESION,
  });
  expect(fin.cuerpo, JSON.stringify(fin.cuerpo)).toEqual({ ok: true });
  return t;
}

async function escenario() {
  const admin = await conectar(ctx, 'admin');
  const operador = await conectar(ctx, 'operador');
  const ventas = await conectar(ctx, 'ventas');
  const catalogo = await prepararCatalogo(admin.n);
  await ctx.prisma.servicio.update({
    where: { id: catalogo.servicioId },
    data: { nombre: 'Disney+ Premium' },
  });
  const crear = async (usuario: string, facturaEn: string) => {
    const r = await operador.n.post('/cuentas', {
      servicioId: catalogo.servicioId,
      usuario,
      clave: 'Clave-Disney-1',
      perfiles: 2,
      facturaEn,
    });
    expect(r.estado).toBe(201);
    return r.cuerpo.id as string;
  };
  const alDia = await crear('disney1@serviciosnat.com', FACTURA_AL_DIA);
  const fallida = await crear('disney2@serviciosnat.com', FACTURA_FALLIDA);
  return {
    admin: admin.n,
    operador: operador.n,
    ventas: ventas.n,
    alDia,
    fallida,
    planId: catalogo.planId,
  };
}

/** Fechas relativas a hoy (las fijas vencían y dejaban la cuenta sin stock). */
const DIA_MS = 86_400_000;
const enDias = (n: number) => new Date(Date.now() + n * DIA_MS).toISOString().slice(0, 10);
const FACTURA_AL_DIA = enDias(20);
const FACTURA_FALLIDA = enDias(18);
const FACTURA_NUEVA = enDias(25);

type Fila = { cuentaId: string; [k: string]: unknown };
const fila = (cuentas: Fila[], id: string) =>
  cuentas.find((c) => c.cuentaId === id) as Fila & {
    ultimaRevision: {
      fechaAplicada: boolean;
      fechaAnterior: string;
      lectura: { situacion: string };
    };
    comparacion: { resultado: string }[];
    conSesion: boolean;
    tareas: { estado: string; enPc: string | null }[];
  };

describe('gestión automática: las tareas las hace la PC (NV ACCESS o NV Robot)', () => {
  it('revisa: solo actualiza la fecha si está al día, y compara los perfiles', async () => {
    const e = await escenario();
    expect((await e.ventas.get('/gestion-automatica/disney')).estado).toBe(403);
    const vista = await e.operador.get('/gestion-automatica/disney');
    expect(vista.estado).toBe(200);
    expect(vista.cuerpo.cuentas).toHaveLength(2);
    expect(JSON.stringify(vista.cuerpo)).not.toContain('disney1@');
    expect((await e.operador.get('/gestion-automatica/prime')).cuerpo.cuentas).toHaveLength(0);
    expect((await e.operador.get('/gestion-automatica/netflix')).cuerpo.cuentas).toHaveLength(0);
    expect((await e.operador.get('/gestion-automatica/spotify')).cuerpo.cuentas).toHaveLength(0);
    expect((await e.operador.get('/gestion-automatica/hulu')).estado).toBe(400);

    const { llave } = await vincular(e.admin, 'PC de Nathan');
    expect((await e.operador.post('/gestion-automatica/disney/revisar', {})).estado).toBe(202);
    const segun = (t: { correo: string }) =>
      t.correo === 'disney1@serviciosnat.com'
        ? { lectura: lectura('al_dia', FACTURA_NUEVA) }
        : { lectura: lectura('pago_fallido', enDias(21)) };
    await hacer(llave, segun);
    await hacer(llave, segun);
    expect((await pc('POST', '/tomar', llave)).cuerpo.tarea).toBeNull();

    const c1 = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(c1.facturaEn?.toISOString().slice(0, 10)).toBe(FACTURA_NUEVA);
    const c2 = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.fallida } });
    expect(c2.facturaEn?.toISOString().slice(0, 10)).toBe(FACTURA_FALLIDA);
    expect(c2.estado).toBe('activa');

    const despues = (await e.operador.get('/gestion-automatica/disney')).cuerpo.cuentas;
    const f1 = fila(despues, e.alDia);
    const f2 = fila(despues, e.fallida);
    expect(f1.ultimaRevision.fechaAplicada).toBe(true);
    expect(f1.ultimaRevision.fechaAnterior).toBe(FACTURA_AL_DIA);
    expect(f1.conSesion).toBe(true);
    expect(f2.ultimaRevision.lectura.situacion).toBe('pago_fallido');
    expect(f2.ultimaRevision.fechaAplicada).toBe(false);
    // Los perfiles del panel se llaman «Perfil 1», «Perfil 2»: no coinciden con Ana y Luis.
    // Se compara por nombre: Ana y Luis sobran en la web y faltan los dos del panel.
    expect(f1.comparacion.map((x) => x.resultado)).toEqual([
      'sobra_en_web',
      'sobra_en_web',
      'falta_en_web',
      'falta_en_web',
    ]);

    // Revisar otra vez la misma fecha no la vuelve a «aplicar».
    await e.operador.post('/gestion-automatica/disney/revisar', { cuentaIds: [e.alDia] });
    await hacer(llave, () => ({ lectura: lectura('al_dia', FACTURA_NUEVA) }));
    const otra = (await e.operador.get('/gestion-automatica/disney')).cuerpo.cuentas;
    expect(fila(otra, e.alDia).ultimaRevision.fechaAplicada).toBe(false);

    // La sesión (storageState) se guarda cifrada, y vuelve a la PC en la siguiente tarea.
    const ses = await ctx.prisma.sesionRobot.findUniqueOrThrow({ where: { cuentaId: e.alDia } });
    expect(ses.sesionCifrada).not.toContain('cookies');
    await e.operador.post('/gestion-automatica/disney/revisar', { cuentaIds: [e.alDia] });
    expect((await pc('POST', '/tomar', llave)).cuerpo.tarea.sesion).toBe(SESION);
  });

  it('cambia la clave, el nombre y el PIN en el panel con lo pedido, con aviso y sin secretos', async () => {
    const e = await escenario();
    const { llave } = await vincular(e.admin, 'PC de Nathan');
    const perfiles = await ctx.prisma.perfilCuenta.findMany({
      where: { cuentaId: e.alDia },
      orderBy: { numero: 'asc' },
    });
    // El perfil 1 lo usa un cliente: a él le llega el aviso del nombre y el PIN.
    await e.operador.post('/cuentas/entrega-web/aptos', {
      perfilIds: perfiles.map((p) => p.id),
      apto: true,
    });
    const cliente = await conectar(ctx, 'cliente');
    const alta = await cliente.n.post('/mi/suscripciones', { planId: e.planId, moneda: 'USD' });
    expect(alta.estado, JSON.stringify(alta.cuerpo)).toBe(201);
    const asignar = await e.operador.post(
      `/cuentas/${e.alDia}/perfiles/${perfiles[0]!.id}/asignar`,
      { suscripcionId: alta.cuerpo.suscripcion.id },
    );
    expect(asignar.estado).toBeLessThan(300);
    const url = `/gestion-automatica/disney/cuentas/${e.alDia}/tareas`;

    // Ventas no puede pedir cambios; un perfil de otra cuenta no vale.
    expect((await e.ventas.post(url, { tipo: 'cerrar_sesiones' })).estado).toBe(403);
    const ajeno = await ctx.prisma.perfilCuenta.findFirstOrThrow({
      where: { cuentaId: e.fallida },
    });
    expect(
      (await e.operador.post(url, { tipo: 'quitar_pin', nombreWeb: 'Ana', perfilId: ajeno.id }))
        .estado,
    ).toBe(404);
    expect(
      (await e.operador.post(url, { tipo: 'poner_pin', nombreWeb: 'Ana', pin: '12' })).estado,
    ).toBe(400);

    const pedidos = [
      { tipo: 'cambiar_clave', clave: 'Nueva-Disney-77' },
      { tipo: 'cerrar_sesiones' },
      { tipo: 'editar_perfil', nombreWeb: 'Ana', nombre: 'Ana TV', perfilId: perfiles[0]!.id },
      { tipo: 'poner_pin', nombreWeb: 'Ana TV', pin: '4321', perfilId: perfiles[0]!.id },
      { tipo: 'crear_perfil', nombre: 'Pedro' },
      { tipo: 'borrar_perfil', nombreWeb: 'Luis' },
    ];
    for (const cuerpo of pedidos) expect((await e.operador.post(url, cuerpo)).estado).toBe(202);

    // La PC recibe cada pedido en orden, con lo que tiene que poner en la plataforma.
    const recibidas: { tipo: string; datos: object; pines: object[]; perfiles: object[] }[] = [];
    for (let i = 0; i < pedidos.length; i++) {
      recibidas.push(
        (await hacer(llave, () => ({ perfiles: [{ nombre: 'Ana TV', conPin: true }] }))) as never,
      );
    }
    expect(recibidas.map((t) => t.tipo)).toEqual(pedidos.map((p) => p.tipo));
    expect(recibidas[0]!.datos).toEqual({ clave: 'Nueva-Disney-77' });
    expect(recibidas[3]!.datos).toMatchObject({ pin: '4321', nombreWeb: 'Ana TV' });
    // Ya con el PIN guardado, la PC lo recibe para entrar a ese perfil.
    // Y los perfiles que debe tener la web: el asignado lleva el nombre del cliente.
    expect(recibidas[4]!.perfiles).toContainEqual({
      numero: perfiles[0]!.numero,
      nombre: expect.not.stringMatching(/^Perfil \d+$/),
      pin: '4321',
    });
    expect(recibidas[4]!.perfiles).toContainEqual(
      expect.objectContaining({ nombre: `Perfil ${perfiles[1]!.numero}` }),
    );
    expect(recibidas[4]!.pines).toEqual([
      { nombre: 'Ana TV', pin: '4321', numero: perfiles[0]!.numero },
    ]);

    const tareas = await ctx.prisma.tareaRobot.findMany({ orderBy: { creadoEn: 'asc' } });
    expect(tareas.map((t) => t.estado)).toEqual(Array(6).fill('lista'));
    // La clave y el PIN pedidos no quedan guardados en la tarea.
    expect(tareas.every((t) => t.datosCifrados === null)).toBe(true);

    const cuenta = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(cifrador.descifrar(cuenta.claveCifrada, contextoClave(cuenta.id))).toBe(
      'Nueva-Disney-77',
    );
    const p0 = await ctx.prisma.perfilCuenta.findUniqueOrThrow({ where: { id: perfiles[0]!.id } });
    expect(p0.nombre).toBe('Ana TV');
    expect(cifrador.descifrar(p0.pinCifrado!, contextoPin(p0.id))).toBe('4321');
    // Borrar en la plataforma no borra nada del panel.
    expect(await ctx.prisma.perfilCuenta.count({ where: { cuentaId: e.alDia } })).toBe(2);

    const avisos = await ctx.prisma.trabajo.findMany({ where: { tipo: 'aviso.datos_acceso' } });
    expect(avisos.map((a) => a.carga)).toEqual(
      expect.arrayContaining([
        { cuentaId: e.alDia, cambios: ['clave'] },
        { cuentaId: e.alDia, perfilId: p0.id, cambios: ['nombre'] },
        { cuentaId: e.alDia, perfilId: p0.id, cambios: ['pin'] },
      ]),
    );

    // Sin los identificadores al azar (un UUID puede traer «4321» por casualidad).
    const auditoria = JSON.stringify(
      await ctx.prisma.auditoria.findMany({ select: { accion: true, antes: true, despues: true } }),
    ).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '');
    expect(auditoria).toContain('robot.tarea_pedida');
    expect(auditoria).toContain('cuenta.clave_cambiada_robot');
    expect(auditoria).not.toContain('Nueva-Disney-77');
    expect(auditoria).not.toContain('4321');
  });

  it('si la PC avisa un error, el panel queda igual y se ve el motivo', async () => {
    const e = await escenario();
    const { llave } = await vincular(e.admin, 'PC de Nathan');
    await ctx.prisma.sesionRobot.create({
      data: { cuentaId: e.alDia, plataforma: 'disney', sesionCifrada: 'x' },
    });
    await e.operador.post(`/gestion-automatica/disney/cuentas/${e.alDia}/tareas`, {
      tipo: 'cambiar_clave',
    });
    const t = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    const fin = await pc('POST', `/tareas/${t.id}/fin`, llave, {
      error: {
        motivo: 'CLAVE_INCORRECTA',
        mensaje: 'Disney+ dice que la contraseña de la web es incorrecta.',
      },
    });
    expect(fin.cuerpo).toEqual({ ok: true });
    const f = await ctx.prisma.tareaRobot.findFirstOrThrow();
    expect(f.estado).toBe('error');
    expect(f.mensaje).toContain('incorrecta');
    expect(f.datosCifrados).toBeNull();
    const cuenta = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(cifrador.descifrar(cuenta.claveCifrada, contextoClave(cuenta.id))).toBe(
      'Clave-Disney-1',
    );
    // Con la clave mala, la sesión guardada tampoco sirve.
    expect(await ctx.prisma.sesionRobot.count()).toBe(0);
  });

  it('cancela una tarea en cola: la PC no la recibe', async () => {
    const e = await escenario();
    const { llave } = await vincular(e.admin, 'PC de Nathan');
    const url = `/gestion-automatica/disney/cuentas/${e.alDia}/tareas`;
    await e.operador.post(url, { tipo: 'cerrar_sesiones' });
    await e.operador.post(url, { tipo: 'revisar' });
    const enCola = await ctx.prisma.tareaRobot.findFirstOrThrow({ where: { tipo: 'revisar' } });
    expect((await e.ventas.post(`/gestion-automatica/tareas/${enCola.id}/cancelar`)).estado).toBe(
      403,
    );
    expect((await e.operador.post(`/gestion-automatica/tareas/${enCola.id}/cancelar`)).estado).toBe(
      200,
    );
    expect(
      (await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: enCola.id } })).estado,
    ).toBe('cancelada');
    const t = await hacer(llave, () => ({}));
    expect(t.tipo).toBe('cerrar_sesiones');
    expect((await pc('POST', '/tomar', llave)).cuerpo.tarea).toBeNull();
  });

  it('cancela de una vez todas las tareas en cola de la plataforma', async () => {
    const e = await escenario();
    const { llave } = await vincular(e.admin, 'PC de Nathan');
    const url = `/gestion-automatica/disney/cuentas/${e.alDia}/tareas`;
    await e.operador.post(url, { tipo: 'cerrar_sesiones' });
    // Esta ya la está haciendo la PC: no se toca.
    const enPc = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    await e.operador.post(url, { tipo: 'cambiar_clave', clave: 'Nueva-Disney-77' });
    await e.operador.post('/gestion-automatica/disney/revisar', {});
    const enCola = await ctx.prisma.tareaRobot.count({ where: { estado: 'en_cola' } });
    expect(enCola).toBeGreaterThanOrEqual(2);

    const ruta = '/gestion-automatica/disney/cancelar-cola';
    expect((await e.ventas.post(ruta)).estado).toBe(403);
    // Otra plataforma no toca las de Disney+.
    expect(
      (await e.operador.post('/gestion-automatica/prime/cancelar-cola')).cuerpo.canceladas,
    ).toBe(0);
    const r = await e.operador.post(ruta);
    expect(r.estado).toBe(200);
    expect(r.cuerpo.canceladas).toBe(enCola);
    expect(await ctx.prisma.tareaRobot.count({ where: { estado: 'en_cola' } })).toBe(0);
    const canceladas = await ctx.prisma.tareaRobot.findMany({ where: { estado: 'cancelada' } });
    expect(canceladas).toHaveLength(enCola);
    expect(canceladas.every((t) => t.datosCifrados === null)).toBe(true);
    expect((await pc('GET', `/tareas/${enPc.id}/estado`, llave)).cuerpo).toEqual({ sigue: true });
    expect(await ctx.prisma.auditoria.count({ where: { accion: 'robot.cola_cancelada' } })).toBe(1);
  });

  it('Automatizaciones: apagada, NV ACCESS no recibe tareas ni se pueden pedir nuevas', async () => {
    const e = await escenario();
    const { llave } = await vincular(e.admin, 'PC de Nathan');
    const url = `/gestion-automatica/disney/cuentas/${e.alDia}/tareas`;
    await e.operador.post(url, { tipo: 'cerrar_sesiones' });

    await ctx.prisma.automatizacion.upsert({
      where: { tipo: 'gestion_automatica' },
      create: { tipo: 'gestion_automatica', activa: false },
      update: { activa: false },
    });
    expect((await pc('POST', '/tomar', llave)).cuerpo.tarea).toBeNull();
    const r = await e.operador.post(url, { tipo: 'revisar' });
    expect(r.estado).toBe(409);
    expect(r.cuerpo.error.codigo).toBe('GESTION_APAGADA');
    // La llave sigue sirviendo (la PC se ve conectada).
    expect((await pc('GET', '/yo', llave)).cuerpo).toEqual({ nombre: 'PC de Nathan' });

    // Encendida otra vez, la PC recibe lo que esperaba en cola.
    await ctx.prisma.automatizacion.update({
      where: { tipo: 'gestion_automatica' },
      data: { activa: true },
    });
    expect((await pc('POST', '/tomar', llave)).cuerpo.tarea.tipo).toBe('cerrar_sesiones');
    expect((await e.operador.post(url, { tipo: 'revisar' })).estado).toBe(202);
  });

  it('muestra lo aprendido y deja olvidarlo (solo con permiso)', async () => {
    const e = await escenario();
    const a = await ctx.prisma.aprendizajeRobot.create({
      data: { plataforma: 'disney', paso: 'Cuenta', texto: 'Mi perfil y cuenta', veces: 2 },
    });
    await ctx.prisma.aprendizajeRobot.create({
      data: { plataforma: 'prime', paso: 'Cuenta', texto: 'Ajustes' },
    });
    const l = await e.operador.get('/gestion-automatica/disney');
    expect(l.cuerpo.aprendizajes).toEqual([
      expect.objectContaining({ id: a.id, paso: 'Cuenta', texto: 'Mi perfil y cuenta', veces: 2 }),
    ]);
    const ruta = `/gestion-automatica/disney/aprendizajes/${a.id}`;
    expect((await e.ventas.delete(ruta)).estado).toBe(403);
    // Lo de otra plataforma no se puede borrar desde esta.
    const otro = await ctx.prisma.aprendizajeRobot.findFirstOrThrow({
      where: { plataforma: 'prime' },
    });
    expect(
      (await e.operador.delete(`/gestion-automatica/disney/aprendizajes/${otro.id}`)).estado,
    ).toBe(404);
    const r = await e.operador.delete(ruta);
    expect(r.estado).toBe(200);
    expect(r.cuerpo.aprendizajes).toEqual([]);
    expect(await ctx.prisma.aprendizajeRobot.count()).toBe(1);
    expect(
      await ctx.prisma.auditoria.count({ where: { accion: 'robot.aprendizaje_olvidado' } }),
    ).toBe(1);
  });

  it('NV ACCESS de punta a punta: /yo, /tomar, /estado, /ayuda, /codigo y /fin, con éxito y con error', async () => {
    const e = await escenario();

    // Vincular pide permiso; la llave sale una sola vez y solo se guarda su huella.
    expect((await e.ventas.post('/gestion-automatica/pcs', { nombre: 'PC' })).estado).toBe(403);
    const v = await vincular(e.admin, 'PC de Nathan');
    expect(v.programa).toBe('nv_access');
    expect(v.llave).toMatch(/^nvpc_[\w-]{43}$/);
    const llave = v.llave;
    const guardada = await ctx.prisma.robotPc.findFirstOrThrow();
    expect(guardada.llaveHash).not.toContain(llave);
    expect(guardada.programa).toBe('nv_access');

    // Sin llave, con una llave mala o con la llave en la URL: no entra.
    expect((await pc('GET', '/yo', null)).estado).toBe(401);
    expect((await pc('POST', '/tomar', null)).estado).toBe(401);
    expect((await pc('POST', '/tomar', 'nvpc_' + 'x'.repeat(43))).estado).toBe(401);
    expect((await pc('GET', `/yo?llave=${llave}`, null)).estado).toBe(401);

    // /yo: el nombre de la PC; el panel la ve conectada.
    const yo = await pc('GET', '/yo', llave);
    expect(yo).toEqual({ estado: 200, cuerpo: { nombre: 'PC de Nathan' } });
    let pcs = (await e.operador.get('/gestion-automatica/pcs')).cuerpo;
    expect(pcs).toEqual([
      expect.objectContaining({ nombre: 'PC de Nathan', programa: 'nv_access', conectada: true }),
    ]);
    expect(pcs[0].ultimaVezEn).toEqual(expect.any(String));
    expect(JSON.stringify(pcs)).not.toContain(llave);

    // /tomar sin trabajo.
    expect((await pc('POST', '/tomar', llave)).cuerpo.tarea).toBeNull();

    // ── Con éxito ──
    const url = `/gestion-automatica/disney/cuentas/${e.alDia}/tareas`;
    await e.operador.post(url, { tipo: 'cambiar_clave', clave: 'Nueva-Clave-123' });
    const tomar = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/robot-pc/tomar',
      headers: { 'x-nv-robot-pc': llave },
    });
    expect(tomar.headers['cache-control']).toContain('no-store');
    const t = tomar.json().tarea;
    expect(Object.keys(t).sort()).toEqual(
      [
        'aprendido',
        'clave',
        'correo',
        'datos',
        'id',
        'pais',
        'perfiles',
        'pines',
        'plataforma',
        'sesion',
        'tipo',
      ].sort(),
    );
    expect(t).toMatchObject({
      plataforma: 'disney',
      tipo: 'cambiar_clave',
      correo: 'disney1@serviciosnat.com',
      clave: 'Clave-Disney-1',
      sesion: null,
      datos: { clave: 'Nueva-Clave-123' },
      pines: [],
      aprendido: {},
    });
    let lista = (await e.operador.get('/gestion-automatica/disney')).cuerpo;
    expect(lista.pcs).toEqual([expect.objectContaining({ nombre: 'PC de Nathan' })]);
    expect(fila(lista.cuentas, e.alDia).tareas[0]).toMatchObject({
      estado: 'trabajando',
      enPc: 'PC de Nathan',
    });

    expect((await pc('GET', `/tareas/${t.id}/estado`, llave)).cuerpo).toEqual({ sigue: true });

    // /ayuda: el panel muestra que la PC espera a la persona; /seguir lo quita.
    expect(
      (await pc('POST', `/tareas/${t.id}/ayuda`, llave, { mensaje: 'x'.repeat(301) })).estado,
    ).toBe(400);
    expect(
      (await pc('POST', `/tareas/${t.id}/ayuda`, llave, { mensaje: 'Resuelve el captcha.' }))
        .cuerpo,
    ).toEqual({ sigue: true });
    let f = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } });
    expect(f.estado).toBe('esperando_ayuda');
    expect(f.mensaje).toBe('En la PC «PC de Nathan»: Resuelve el captcha.');
    expect((await pc('POST', `/tareas/${t.id}/seguir`, llave)).cuerpo).toEqual({ sigue: true });
    f = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } });
    expect(f.estado).toBe('trabajando');

    // /codigo: sin buzones ni proveedor no hay código (no falla).
    expect((await pc('POST', `/tareas/${t.id}/codigo`, llave, { desde: 'ayer' })).estado).toBe(400);
    expect(
      (await pc('POST', `/tareas/${t.id}/codigo`, llave, { desde: new Date().toISOString() }))
        .cuerpo,
    ).toEqual({ codigo: null });

    // /aprender: lo que pulsó la persona queda para la próxima vez.
    expect(
      (await pc('POST', `/tareas/${t.id}/aprender`, llave, { paso: 'Cuenta', texto: 'Mi cuenta' }))
        .cuerpo,
    ).toEqual({ ok: true });
    expect(await ctx.prisma.aprendizajeRobot.count({ where: { plataforma: 'disney' } })).toBe(1);

    // /fin: la clave que queda es la pedida, aunque la PC diga otra.
    const fin = await pc('POST', `/tareas/${t.id}/fin`, llave, {
      resultado: { mensaje: 'Contraseña cambiada.', claveNueva: 'Otra-Clave-999' },
      sesion: SESION,
    });
    expect(fin.cuerpo).toEqual({ ok: true });
    f = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } });
    expect(f.estado).toBe('lista');
    expect(f.mensaje).toBe('Contraseña cambiada.');
    expect(f.datosCifrados).toBeNull();
    const cuenta = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(cifrador.descifrar(cuenta.claveCifrada, contextoClave(e.alDia))).toBe('Nueva-Clave-123');
    expect(await ctx.prisma.sesionRobot.count({ where: { cuentaId: e.alDia } })).toBe(1);
    // Ya terminada: /estado dice que no sigue y otro /fin no cuenta.
    expect((await pc('GET', `/tareas/${t.id}/estado`, llave)).cuerpo).toEqual({ sigue: false });
    expect(
      (await pc('POST', `/tareas/${t.id}/fin`, llave, { error: { motivo: 'X', mensaje: 'x' } }))
        .cuerpo,
    ).toEqual({ ok: false });

    // ── Con error ──
    await e.operador.post(url, { tipo: 'revisar' });
    const t2 = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    expect(t2.sesion).toBe(SESION);
    const err = await pc('POST', `/tareas/${t2.id}/fin`, llave, {
      error: { motivo: 'NO_SE_PUDO', mensaje: 'Disney+ no cargó la página de la cuenta.' },
    });
    expect(err.cuerpo).toEqual({ ok: true });
    f = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t2.id } });
    expect(f.estado).toBe('error');
    expect(f.mensaje).toContain('no cargó');
    // Un error que no es de la clave conserva la sesión.
    expect(await ctx.prisma.sesionRobot.count({ where: { cuentaId: e.alDia } })).toBe(1);

    // Con error, pero el robot ya había entrado: guarda la sesión nueva igual.
    await e.operador.post(url, { tipo: 'revisar' });
    const t2b = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    const otraSesion = JSON.stringify({ cookies: [{ name: 'otra', value: '2' }], origins: [] });
    expect(
      (
        await pc('POST', `/tareas/${t2b.id}/fin`, llave, {
          error: { motivo: 'NO_SE_PUDO', mensaje: 'Spotify no respondió.' },
          sesion: otraSesion,
        })
      ).cuerpo,
    ).toEqual({ ok: true });
    await e.operador.post(url, { tipo: 'revisar' });
    const t2c = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    expect(t2c.sesion).toBe(otraSesion);
    await pc('POST', `/tareas/${t2c.id}/fin`, llave, { error: { motivo: 'X', mensaje: 'x' } });

    // Cancelada desde el panel: la PC lo ve y lo que avise ya no cuenta.
    await e.operador.post(url, { tipo: 'revisar' });
    const t3 = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    expect((await e.operador.post(`/gestion-automatica/tareas/${t3.id}/cancelar`)).estado).toBe(
      200,
    );
    expect((await pc('GET', `/tareas/${t3.id}/estado`, llave)).cuerpo).toEqual({ sigue: false });
    expect(
      (
        await pc('POST', `/tareas/${t3.id}/fin`, llave, {
          resultado: { mensaje: null },
          sesion: '',
        })
      ).cuerpo,
    ).toEqual({ ok: false });
    expect((await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t3.id } })).estado).toBe(
      'cancelada',
    );

    // Si la PC pide otra sin terminar la anterior, es que se cerró: esa queda con aviso.
    await e.operador.post(url, { tipo: 'revisar' });
    const t4 = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    await pc('POST', '/tomar', llave);
    const f4 = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t4.id } });
    expect(f4.estado).toBe('error');
    expect(f4.mensaje).toContain('Se cerró el programa en la PC');

    // Otra PC no puede tocar una tarea ajena.
    await e.operador.post(url, { tipo: 'revisar' });
    const t5 = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    const otra = await vincular(e.admin, 'Otra PC');
    expect((await pc('GET', `/tareas/${t5.id}/estado`, otra.llave)).cuerpo).toEqual({
      sigue: false,
    });
    expect(
      (
        await pc('POST', `/tareas/${t5.id}/fin`, otra.llave, {
          error: { motivo: 'X', mensaje: 'x' },
        })
      ).cuerpo,
    ).toEqual({ ok: false });

    // Quitada desde el panel, la llave deja de servir (la PC queda anotada, no se borra).
    pcs = (await e.operador.delete(`/gestion-automatica/pcs/${v.id}`)).cuerpo;
    expect(pcs.map((x: { nombre: string }) => x.nombre)).toEqual(['Otra PC']);
    expect((await pc('GET', '/yo', llave)).estado).toBe(401);
    expect((await pc('POST', '/tomar', llave)).estado).toBe(401);
    expect(await ctx.prisma.robotPc.count()).toBe(2);
    lista = (await e.operador.get('/gestion-automatica/disney')).cuerpo;
    expect(lista.pcs.map((x: { nombre: string }) => x.nombre)).toEqual(['Otra PC']);
    expect(
      await ctx.prisma.auditoria.count({
        where: { accion: { in: ['robot.pc_vinculada', 'robot.pc_quitada'] } },
      }),
    ).toBe(3);
    const auditoria = JSON.stringify(await ctx.prisma.auditoria.findMany());
    expect(auditoria).not.toContain(llave);
    expect(auditoria).not.toContain('Nueva-Clave-123');
  });

  it('cada programa recibe solo sus plataformas: NV Robot (Disney+/Prime), NV ACCESS todas', async () => {
    const e = await escenario();
    // Una cuenta de Netflix.
    const catalogo = await ctx.prisma.servicio.findFirstOrThrow({
      where: { nombre: 'Disney+ Premium' },
    });
    const netflix = await ctx.prisma.servicio.create({
      data: {
        proveedorId: catalogo.proveedorId,
        nombre: 'Netflix Premium',
        slug: 'netflix-premium',
      },
    });
    const r = await e.operador.post('/cuentas', {
      servicioId: netflix.id,
      usuario: 'netflix1@serviciosnat.com',
      clave: 'Clave-Netflix-1',
      perfiles: 2,
      facturaEn: FACTURA_AL_DIA,
    });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
    const vista = (await e.operador.get('/gestion-automatica/netflix')).cuerpo;
    expect(vista.cuentas.map((c: Fila) => c.cuentaId)).toEqual([r.cuerpo.id]);

    const viejo = await vincular(e.admin, 'PC vieja', 'nv_robot');
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    expect((await e.operador.post('/gestion-automatica/netflix/revisar', {})).estado).toBe(202);
    expect((await pc('POST', '/tomar', viejo.llave)).cuerpo.tarea).toBeNull();
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t).toMatchObject({
      plataforma: 'netflix',
      tipo: 'revisar',
      correo: 'netflix1@serviciosnat.com',
    });

    // Disney+ lo pueden hacer los dos.
    await e.operador.post('/gestion-automatica/disney/revisar', { cuentaIds: [e.alDia] });
    expect((await pc('POST', '/tomar', viejo.llave)).cuerpo.tarea.plataforma).toBe('disney');
  });

  it('NV Cuentas: NV ACCESS busca la cuenta por correo y pide tareas (sin claves ni PIN a la vista)', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const viejo = await vincular(e.admin, 'PC vieja', 'nv_robot');
    // Sin llave no hay nada.
    expect((await pc('GET', '/cuentas?correo=disney1@serviciosnat.com', null)).estado).toBe(401);
    // Correo exacto (mayúsculas y espacios no importan); uno que no está da null.
    const b = await pc('GET', '/cuentas?correo=%20Disney1@ServiciosNat.com', nuevo.llave);
    expect(b.estado, JSON.stringify(b.cuerpo)).toBe(200);
    const c = b.cuerpo.cuenta;
    expect(c).toMatchObject({
      cuentaId: e.alDia,
      plataforma: 'disney',
      servicio: 'Disney+ Premium',
    });
    expect(c.perfilesPanel).toHaveLength(2);
    expect(JSON.stringify(b.cuerpo)).not.toMatch(/Clave-Disney-1|disney1@serviciosnat/);
    expect((await pc('GET', '/cuentas?correo=nadie@serviciosnat.com', nuevo.llave)).cuerpo).toEqual(
      { cuenta: null },
    );
    expect((await pc('GET', '/cuentas?correo=no-es-correo', nuevo.llave)).estado).toBe(400);

    // Poner PIN sin escribirlo: usa el del panel; si el perfil no tiene, lo pide.
    const perfil = c.perfilesPanel[0];
    const sinPin = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'poner_pin',
      nombreWeb: perfil.nombre,
      perfilId: perfil.perfilId,
    });
    expect(sinPin.estado).toBe(400);
    expect(sinPin.cuerpo.codigo ?? sinPin.cuerpo.code ?? JSON.stringify(sinPin.cuerpo)).toMatch(
      /FALTA_PIN/,
    );
    await ctx.prisma.perfilCuenta.update({
      where: { id: perfil.perfilId },
      data: { pinCifrado: cifrador.cifrar('4321', contextoPin(perfil.perfilId)) },
    });
    const conPin = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'poner_pin',
      nombreWeb: perfil.nombre,
      perfilId: perfil.perfilId,
    });
    expect(conPin.estado, JSON.stringify(conPin.cuerpo)).toBe(200);
    expect(conPin.cuerpo.tarea).toMatchObject({ tipo: 'poner_pin', estado: 'en_cola' });
    expect(JSON.stringify(conPin.cuerpo)).not.toMatch(/4321/);

    // Recuperar contraseña y código de inicio: solo NV ACCESS los recibe.
    const rec = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'recuperar_clave',
    });
    expect(rec.estado).toBe(200);
    const t1 = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t1).toMatchObject({ tipo: 'poner_pin', datos: { pin: '4321' } });
    expect((await pc('POST', '/tomar', viejo.llave)).cuerpo.tarea).toBeNull();
    const t2 = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t2).toMatchObject({ tipo: 'recuperar_clave', correo: 'disney1@serviciosnat.com' });
    await pc('POST', `/tareas/${t2.id}/fin`, nuevo.llave, {
      resultado: { mensaje: 'Disney+ mandó el enlace para crear otra contraseña.' },
      sesion: SESION,
    });
    const visto = await pc('GET', `/tareas/${t2.id}`, nuevo.llave);
    expect(visto.cuerpo.tarea).toMatchObject({
      estado: 'lista',
      mensaje: expect.stringMatching(/enlace/),
    });
    // La tarea pedida por NV ACCESS se ve también en el panel.
    const panel = (await e.operador.get('/gestion-automatica/disney')).cuerpo;
    expect(fila(panel.cuentas, e.alDia).tareas.map((t) => (t as { tipo?: string }).tipo)).toEqual(
      expect.arrayContaining(['recuperar_clave', 'poner_pin']),
    );
  });

  it('NV Cuentas: lista de una plataforma (filtro por dominio) y «Revisar todas» sin repetir', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const viejo = await vincular(e.admin, 'PC vieja', 'nv_robot');
    const { servicioId } = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.alDia },
      select: { servicioId: true },
    });
    const otra = await e.operador.post('/cuentas', {
      servicioId,
      usuario: 'alguien@gmail.com',
      clave: 'Clave-Gmail-1',
      perfiles: 1,
      facturaEn: FACTURA_AL_DIA,
    });
    expect(otra.estado).toBe(201);

    expect((await pc('GET', '/lista?plataforma=disney', null)).estado).toBe(401);
    expect((await pc('GET', '/lista?plataforma=nada', nuevo.llave)).estado).toBe(400);
    const todas = await pc('GET', '/lista?plataforma=disney', nuevo.llave);
    expect(todas.estado, JSON.stringify(todas.cuerpo)).toBe(200);
    expect(todas.cuerpo.cuentas).toHaveLength(3);
    expect(JSON.stringify(todas.cuerpo)).not.toMatch(/Clave-|disney1@|alguien@/);
    // Solo las @serviciosnat.com (con o sin «@», en mayúsculas da igual).
    const propias = await pc(
      'GET',
      '/lista?plataforma=disney&dominio=@ServiciosNat.com',
      nuevo.llave,
    );
    expect(propias.cuerpo.cuentas.map((c: { cuentaId: string }) => c.cuentaId).sort()).toEqual(
      [e.alDia, e.fallida].sort(),
    );
    expect(propias.cuerpo.cuentas[0]).toMatchObject({
      servicio: 'Disney+ Premium',
      modo: 'perfiles',
      situacion: null,
      enCola: false,
    });
    expect((await pc('GET', '/lista?plataforma=spotify', nuevo.llave)).cuerpo.cuentas).toEqual([]);
    // NV Robot (la vieja) no sabe Spotify.
    expect((await pc('GET', '/lista?plataforma=spotify', viejo.llave)).estado).toBe(409);

    const ids = propias.cuerpo.cuentas.map((c: { cuentaId: string }) => c.cuentaId);
    const r1 = await pc('POST', '/revisar', nuevo.llave, { cuentaIds: ids });
    expect(r1.estado, JSON.stringify(r1.cuerpo)).toBe(200);
    expect(r1.cuerpo).toEqual({ pedidas: 2, yaEnCola: 0 });
    const r2 = await pc('POST', '/revisar', nuevo.llave, { cuentaIds: ids });
    expect(r2.cuerpo).toEqual({ pedidas: 0, yaEnCola: 2 });
    expect((await pc('POST', '/revisar', nuevo.llave, { cuentaIds: [] })).estado).toBe(400);
    const despues = await pc(
      'GET',
      '/lista?plataforma=disney&dominio=serviciosnat.com',
      nuevo.llave,
    );
    expect(despues.cuerpo.cuentas.every((c: { enCola: boolean }) => c.enCola)).toBe(true);
    // La PC las toma una por una.
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t).toMatchObject({ tipo: 'revisar' });
    expect(t.correo).toMatch(/@serviciosnat\.com$/);
  });

  it('NV Cuentas: cancela una tarea o todas las que esperan en la cola', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    expect((await pc('POST', '/cancelar', null, { todas: true })).estado).toBe(401);
    expect((await pc('POST', '/cancelar', nuevo.llave, {})).estado).toBe(400);
    await pc('POST', '/revisar', nuevo.llave, { cuentaIds: [e.alDia, e.fallida] });
    const l = await pc('GET', '/lista?plataforma=disney', nuevo.llave);
    const uno = l.cuerpo.cuentas.find((c: { cuentaId: string }) => c.cuentaId === e.alDia);
    expect(uno.tareaId).toEqual(expect.any(String));
    // Una sola.
    const c1 = await pc('POST', '/cancelar', nuevo.llave, { tareaId: uno.tareaId });
    expect(c1.estado, JSON.stringify(c1.cuerpo)).toBe(200);
    expect(c1.cuerpo).toEqual({ canceladas: 1 });
    expect((await pc('POST', '/cancelar', nuevo.llave, { tareaId: uno.tareaId })).cuerpo).toEqual({
      canceladas: 0,
    });
    const visto = await pc('GET', `/tareas/${uno.tareaId}`, nuevo.llave);
    expect(visto.cuerpo.tarea.estado).toBe('cancelada');
    // Todas las de la cola (de otra plataforma no toca nada).
    expect(
      (await pc('POST', '/cancelar', nuevo.llave, { todas: true, plataforma: 'spotify' })).cuerpo,
    ).toEqual({ canceladas: 0 });
    expect((await pc('POST', '/cancelar', nuevo.llave, { todas: true })).cuerpo).toEqual({
      canceladas: 1,
    });
    expect((await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea).toBeNull();
    const despues = await pc('GET', '/lista?plataforma=disney', nuevo.llave);
    expect(
      despues.cuerpo.cuentas.every(
        (c: { enCola: boolean; tareaId: null }) => !c.enCola && !c.tareaId,
      ),
    ).toBe(true);
  });

  it('NV Cuentas: cortar cliente pone PIN nuevo y «Perfil N» en el panel; la revisión trae el análisis y pone fecha, pago, plan y país', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const viejo = await vincular(e.admin, 'PC vieja', 'nv_robot');
    const c = (await pc('GET', '/cuentas?correo=disney1@serviciosnat.com', nuevo.llave)).cuerpo
      .cuenta;
    const perfil = c.perfilesPanel[1];
    await ctx.prisma.perfilCuenta.update({
      where: { id: perfil.perfilId },
      data: { nombre: 'Nacho', pinCifrado: cifrador.cifrar('2222', contextoPin(perfil.perfilId)) },
    });
    const corte = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'cortar_cliente',
      nombreWeb: 'Nacho',
      perfilId: perfil.perfilId,
    });
    expect(corte.estado, JSON.stringify(corte.cuerpo)).toBe(200);
    expect(corte.cuerpo.tarea).toMatchObject({ tipo: 'cortar_cliente', detalle: 'Nacho' });
    const sinPerfil = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'cerrar_dispositivos',
    });
    expect(sinPerfil.cuerpo.tarea).toMatchObject({ detalle: 'sin perfil' });
    // NV Robot no las sabe hacer: solo NV ACCESS las recibe.
    expect((await pc('POST', '/tomar', viejo.llave)).cuerpo.tarea).toBeNull();
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t.tipo).toBe('cortar_cliente');
    expect(t.datos.nombre).toBe(`Perfil ${perfil.numero}`);
    expect(t.datos.nombreWeb).toBe('Nacho');
    expect(t.datos.pin).toMatch(/^\d{4}$/);
    expect(t.datos.pin).not.toBe('2222');
    const fin = await pc('POST', `/tareas/${t.id}/fin`, nuevo.llave, {
      resultado: { mensaje: 'Cliente cortado.' },
      sesion: SESION,
    });
    expect(fin.estado, JSON.stringify(fin.cuerpo)).toBe(200);
    const p = await ctx.prisma.perfilCuenta.findUniqueOrThrow({ where: { id: perfil.perfilId } });
    expect(p.nombre).toBe(`Perfil ${perfil.numero}`);
    expect(cifrador.descifrar(p.pinCifrado!, contextoPin(p.id))).toBe(t.datos.pin);

    // La revisión de NV ACCESS trae el análisis detallado y se guarda tal cual.
    const t2 = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    await pc('POST', `/tareas/${t2.id}/fin`, nuevo.llave, {
      resultado: { mensaje: null },
      sesion: SESION,
    });
    const rev = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, { tipo: 'revisar' });
    const t3 = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t3.id).toBe(rev.cuerpo.tarea.id);
    const informe = {
      correo: 'disney1@serviciosnat.com',
      plan: 'Disney+ Premium (mensual)',
      facturadoPor: null,
      metodoPago: 'Visa ···· 2272',
      moneda: 'CLP',
      pais: 'CL',
      dispositivos: [
        {
          tipo: 'Chrome Browser',
          lugar: 'Lima, Lma, PE',
          perfil: 'Nacho',
          cuando: 'sesión activa',
          actual: true,
        },
        {
          tipo: 'Android TV Device',
          lugar: 'Guanta, B, VE',
          perfil: null,
          cuando: null,
          actual: false,
        },
      ],
      pines: [{ nombre: 'Nacho', estado: 'distinto' }],
    };
    await ctx.prisma.cuentaServicio.update({
      where: { id: e.alDia },
      data: { plan: 'Estándar', pais: null, metodoPago: null },
    });
    const fin3 = await pc('POST', `/tareas/${t3.id}/fin`, nuevo.llave, {
      resultado: { lectura: { ...lectura('al_dia', FACTURA_NUEVA), informe }, mensaje: 'ok' },
      sesion: SESION,
    });
    expect(fin3.estado, JSON.stringify(fin3.cuerpo)).toBe(200);
    const visto = (await pc('GET', `/tareas/${t3.id}`, nuevo.llave)).cuerpo.tarea;
    expect(visto.lectura.informe).toEqual(informe);
    // La revisión pone sola la fecha del «Próximo cargo», el método de pago, el plan y el país.
    expect(visto.fechaAplicada).toBe(true);
    const c3 = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(c3.facturaEn?.toISOString().slice(0, 10)).toBe(FACTURA_NUEVA);
    expect(c3).toMatchObject({ metodoPago: 'Visa ···· 2272', plan: 'Premium', pais: 'CL' });
    expect(
      await ctx.prisma.auditoria.count({ where: { accion: 'cuenta.facturacion_robot' } }),
    ).toBe(1);

    // La cobra Movistar (sin fecha en la web) y sigue activa pasada la fecha del panel:
    // la fecha pasa al mes siguiente, y queda «Movistar» y Chile.
    const vencida = new Date(Date.now() - 3 * DIA_MS);
    await ctx.prisma.cuentaServicio.update({
      where: { id: e.alDia },
      data: { facturaEn: vencida },
    });
    await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, { tipo: 'revisar' });
    const t4 = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    const movistar = {
      ...informe,
      facturadoPor: 'Movistar',
      metodoPago: 'Movistar',
      moneda: null,
      pais: 'CL',
    };
    const fin4 = await pc('POST', `/tareas/${t4.id}/fin`, nuevo.llave, {
      resultado: {
        lectura: {
          situacion: 'al_dia',
          plan: 'Disney+ Premium',
          vencimiento: null,
          perfiles: null,
          dispositivos: 2,
          informe: movistar,
        },
        mensaje: 'ok',
      },
      sesion: SESION,
    });
    expect(fin4.estado, JSON.stringify(fin4.cuerpo)).toBe(200);
    const c4 = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    const esperada = new Date(Date.UTC(vencida.getUTCFullYear(), vencida.getUTCMonth() + 1, 1));
    esperada.setUTCDate(
      Math.min(
        vencida.getUTCDate(),
        new Date(Date.UTC(esperada.getUTCFullYear(), esperada.getUTCMonth() + 1, 0)).getUTCDate(),
      ),
    );
    expect(c4.facturaEn?.toISOString().slice(0, 10)).toBe(esperada.toISOString().slice(0, 10));
    expect(c4.metodoPago).toBe('Movistar');

    // Y la fecha se puede poner a mano desde NV ACCESS.
    const malo = await pc('POST', `/cuentas/${e.alDia}/fecha`, nuevo.llave, {
      fecha: '2026-02-31',
    });
    expect(malo.estado).toBe(400);
    const puesta = await pc('POST', `/cuentas/${e.alDia}/fecha`, nuevo.llave, {
      fecha: FACTURA_NUEVA,
    });
    expect(puesta.estado, JSON.stringify(puesta.cuerpo)).toBe(200);
    expect(puesta.cuerpo).toEqual({ facturaEn: FACTURA_NUEVA });
    expect(
      await ctx.prisma.auditoria.count({ where: { accion: 'cuenta.vencimiento_nv_access' } }),
    ).toBe(1);
  });

  it('NV Cuentas: «Código QR» lleva el código de la TV y el cliente solo a NV ACCESS', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const viejo = await vincular(e.admin, 'PC vieja', 'nv_robot');
    const malo = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'activar_tv',
      codigo: '0705-144',
    });
    expect(malo.estado).toBe(400);
    const pedido = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'activar_tv',
      codigo: '07051449',
      cliente: 'Ana Pérez',
    });
    expect(pedido.estado, JSON.stringify(pedido.cuerpo)).toBe(200);
    expect(pedido.cuerpo.tarea).toMatchObject({
      tipo: 'activar_tv',
      detalle: '0705-1449 · Ana Pérez',
    });
    expect((await pc('POST', '/tomar', viejo.llave)).cuerpo.tarea).toBeNull();
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t.tipo).toBe('activar_tv');
    expect(t.datos).toMatchObject({ codigo: '07051449', cliente: 'Ana Pérez' });
    const fin = await pc('POST', `/tareas/${t.id}/fin`, nuevo.llave, {
      resultado: { mensaje: 'TV activada.' },
      sesion: SESION,
    });
    expect(fin.cuerpo).toEqual({ ok: true });
  });

  it('NV Cuentas: corte de Disney+, el robot deja la web lista y el panel corta con misma contraseña y PIN nuevo', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const c = (await pc('GET', '/cuentas?correo=disney1@serviciosnat.com', nuevo.llave)).cuerpo
      .cuenta;
    const perfil = c.perfilesPanel[0];
    const pedir = () =>
      pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
        tipo: 'cortar_cliente',
        nombreWeb: 'Eduardo',
        perfilId: perfil.perfilId,
      });
    const ficha = await ctx.prisma.cliente.create({ data: { nombre: 'Eduardo' } });
    const sus = await ctx.prisma.suscripcion.create({
      data: {
        clienteId: ficha.id,
        planId: e.planId,
        moneda: 'USD',
        estado: 'activa',
        venceEn: new Date(Date.now() + 5 * DIA_MS),
      },
    });
    const asignar = await e.operador.post(
      `/cuentas/${e.alDia}/perfiles/${perfil.perfilId}/asignar`,
      {
        suscripcionId: sus.id,
      },
    );
    expect(asignar.estado, JSON.stringify(asignar.cuerpo)).toBe(201);
    const claveAntes = (
      await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } })
    ).claveCifrada;
    // Al día: el robot no lo corta.
    expect((await pedir()).cuerpo.error.codigo).toBe('NO_VENCE');
    await ctx.prisma.suscripcion.update({
      where: { id: sus.id },
      data: { estado: 'en_gracia', venceEn: new Date(Date.now() - 2 * DIA_MS) },
    });
    const corte = await pedir();
    expect(corte.estado, JSON.stringify(corte.cuerpo)).toBe(200);
    // Hasta que el robot termina, el panel no corta.
    expect((await ctx.prisma.suscripcion.findUniqueOrThrow({ where: { id: sus.id } })).estado).toBe(
      'en_gracia',
    );
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t.datos.pin).toMatch(/^\d{4}$/);
    const fin = await pc('POST', `/tareas/${t.id}/fin`, nuevo.llave, {
      resultado: { mensaje: 'Disney+ listo: PIN nuevo y perfil renombrado a «1».' },
      sesion: SESION,
    });
    expect(fin.cuerpo, JSON.stringify(fin.cuerpo)).toEqual({ ok: true });
    expect((await ctx.prisma.suscripcion.findUniqueOrThrow({ where: { id: sus.id } })).estado).toBe(
      'suspendida',
    );
    const p = await ctx.prisma.perfilCuenta.findUniqueOrThrow({ where: { id: perfil.perfilId } });
    expect(p.estado).toBe('libre');
    expect(cifrador.descifrar(p.pinCifrado!, contextoPin(p.id))).toBe(t.datos.pin);
    // Misma contraseña.
    expect(
      (await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } })).claveCifrada,
    ).toBe(claveAntes);
    const hecha = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } });
    expect(hecha.mensaje).toMatch(/quedó cortado en NV Streaming/);
  });

  it('NV Cuentas: corte de Prime Video, el PIN nuevo es de 5 cifras', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const c = (await pc('GET', '/cuentas?correo=disney1@serviciosnat.com', nuevo.llave)).cuerpo
      .cuenta;
    const perfil = c.perfilesPanel[0];
    const servicio = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.alDia },
      select: { servicioId: true },
    });
    await ctx.prisma.servicio.update({
      where: { id: servicio.servicioId },
      data: { nombre: 'Prime Video' },
    });
    const ficha = await ctx.prisma.cliente.create({ data: { nombre: 'Ricardo Lamus' } });
    const sus = await ctx.prisma.suscripcion.create({
      data: {
        clienteId: ficha.id,
        planId: e.planId,
        moneda: 'USD',
        estado: 'en_gracia',
        venceEn: new Date(Date.now() - 2 * DIA_MS),
      },
    });
    const asignar = await e.operador.post(
      `/cuentas/${e.alDia}/perfiles/${perfil.perfilId}/asignar`,
      { suscripcionId: sus.id },
    );
    expect(asignar.estado, JSON.stringify(asignar.cuerpo)).toBe(201);
    const corte = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'cortar_cliente',
      nombreWeb: 'Ricardo Lamus',
      perfilId: perfil.perfilId,
    });
    expect(corte.estado, JSON.stringify(corte.cuerpo)).toBe(200);
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t.datos.pin).toMatch(/^\d{5}$/);
    const fin = await pc('POST', `/tareas/${t.id}/fin`, nuevo.llave, {
      resultado: { mensaje: 'Prime Video listo.', pin: t.datos.pin },
      sesion: SESION,
    });
    expect(fin.cuerpo, JSON.stringify(fin.cuerpo)).toEqual({ ok: true });
    const p = await ctx.prisma.perfilCuenta.findUniqueOrThrow({ where: { id: perfil.perfilId } });
    expect(cifrador.descifrar(p.pinCifrado!, contextoPin(p.id))).toBe(t.datos.pin);
  });

  it('NV Cuentas: corte de Spotify, primero el panel corta y guarda la clave, luego el robot la pone; si falla se reintenta con la misma', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const c = (await pc('GET', '/cuentas?correo=disney1@serviciosnat.com', nuevo.llave)).cuerpo
      .cuenta;
    const cupo = c.perfilesPanel[0];
    const pedir = (perfilId = cupo.perfilId) =>
      pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
        tipo: 'cortar_cliente',
        nombreWeb: 'Cupo 1',
        perfilId,
      });
    const ficha = await ctx.prisma.cliente.create({ data: { nombre: 'Jesus Ramirez' } });
    const sus = await ctx.prisma.suscripcion.create({
      data: {
        clienteId: ficha.id,
        planId: e.planId,
        moneda: 'USD',
        estado: 'activa',
        venceEn: new Date(Date.now() + 5 * DIA_MS),
      },
    });
    const asignar = await e.operador.post(`/cuentas/${e.alDia}/perfiles/${cupo.perfilId}/asignar`, {
      suscripcionId: sus.id,
    });
    expect(asignar.estado, JSON.stringify(asignar.cuerpo)).toBe(201);
    const servicio = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.alDia },
      select: { servicioId: true },
    });
    await ctx.prisma.servicio.update({
      where: { id: servicio.servicioId },
      data: { nombre: 'Spotify Premium' },
    });
    // Sin cliente en el cupo no hay nada que cortar.
    expect((await pedir(c.perfilesPanel[1].perfilId)).cuerpo.error.codigo).toBe('SIN_CLIENTE');
    // Todavía no vence: el robot no toca Spotify.
    expect((await pedir()).cuerpo.error.codigo).toBe('NO_VENCE');
    await ctx.prisma.suscripcion.update({
      where: { id: sus.id },
      data: { estado: 'en_gracia', venceEn: new Date(Date.now() - 3 * DIA_MS) },
    });
    const corte = await pedir();
    expect(corte.estado, JSON.stringify(corte.cuerpo)).toBe(200);
    // El panel cortó al pedirlo: cupo libre, suscripción suspendida, clave nueva guardada.
    expect((await ctx.prisma.suscripcion.findUniqueOrThrow({ where: { id: sus.id } })).estado).toBe(
      'suspendida',
    );
    const p = await ctx.prisma.perfilCuenta.findUniqueOrThrow({ where: { id: cupo.perfilId } });
    expect(p.estado).toBe('libre');
    const claveCuenta = async () =>
      cifrador.descifrar(
        (await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } }))
          .claveCifrada,
        contextoClave(e.alDia),
      );
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t.tipo).toBe('cortar_cliente');
    expect(t.datos.clave).toMatch(/^[A-Z][a-z]+\d{5}[@$]$/);
    expect(t.datos.pin).toBeUndefined();
    expect(await claveCuenta()).toBe(t.datos.clave);
    // Sin buzones no hay enlace (no falla).
    const enlace = await pc('POST', `/tareas/${t.id}/enlace`, nuevo.llave, {
      desde: new Date().toISOString(),
    });
    expect(enlace.cuerpo).toEqual({ enlace: null });
    // El robot se queda colgado después de «Crear contraseña»: la clave no se pierde.
    const falla = await pc('POST', `/tareas/${t.id}/fin`, nuevo.llave, {
      error: { motivo: 'NO_SE_PUDO', mensaje: 'Spotify no mostró «Todo listo».' },
    });
    expect(falla.cuerpo, JSON.stringify(falla.cuerpo)).toEqual({ ok: true });
    const fallida = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } });
    expect(fallida.estado).toBe('error');
    expect(fallida.mensaje).toMatch(/Spotify aún no tiene la clave nueva/);
    expect(await claveCuenta()).toBe(t.datos.clave);
    // Reintento en el mismo cupo (ya libre): el robot recibe la MISMA clave.
    const otra = await pedir();
    expect(otra.estado, JSON.stringify(otra.cuerpo)).toBe(200);
    const t2 = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t2.datos.clave).toBe(t.datos.clave);
    const fin = await pc('POST', `/tareas/${t2.id}/fin`, nuevo.llave, {
      resultado: { mensaje: 'Spotify aceptó la contraseña nueva.' },
      sesion: SESION,
    });
    expect(fin.cuerpo, JSON.stringify(fin.cuerpo)).toEqual({ ok: true });
    expect(await claveCuenta()).toBe(t.datos.clave);
    const tarea = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t2.id } });
    expect(tarea.estado).toBe('lista');
    expect(tarea.mensaje).toMatch(/Spotify ya tiene la contraseña nueva/);
    // Ya salió bien: un cupo libre sin corte pendiente no tiene nada que cortar.
    expect((await pedir()).cuerpo.error.codigo).toBe('SIN_CLIENTE');
  });

  it('Netflix: «Cambiar contraseña» va con la NVPN del país de la cuenta y el enlace del correo', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const { servicioId } = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.alDia },
      select: { servicioId: true },
    });
    await ctx.prisma.servicio.update({
      where: { id: servicioId },
      data: { nombre: 'Netflix Premium' },
    });
    const pedir = () =>
      pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, { tipo: 'cambiar_clave' });
    const claveCuenta = async () =>
      cifrador.descifrar(
        (await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } }))
          .claveCifrada,
        contextoClave(e.alDia),
      );
    // Sin país no sabe dónde encender la NVPN.
    expect((await pedir()).cuerpo.error.codigo).toBe('FALTA_PAIS');
    await ctx.prisma.cuentaServicio.update({ where: { id: e.alDia }, data: { pais: 'CO' } });
    const r = await pedir();
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t).toMatchObject({ tipo: 'cambiar_clave', plataforma: 'netflix', pais: 'CO' });
    expect(t.porEnlace).toBe(true);
    expect(t.datos.clave).toBeTruthy();
    // Sin buzones no hay enlace (no falla).
    const enlace = await pc('POST', `/tareas/${t.id}/enlace`, nuevo.llave, {
      desde: new Date().toISOString(),
    });
    expect(enlace.cuerpo).toEqual({ enlace: null });
    // Falla después de crear la clave: el panel no la cambia, pero el reintento usa la misma.
    await pc('POST', `/tareas/${t.id}/fin`, nuevo.llave, {
      error: { motivo: 'NO_SE_PUDO', mensaje: 'Netflix no confirmó el cambio.' },
    });
    const fallida = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } });
    expect(fallida.estado).toBe('error');
    expect(fallida.mensaje).toMatch(/se usa la misma/);
    expect(await claveCuenta()).toBe('Clave-Disney-1');
    expect((await pedir()).estado).toBe(200);
    const t2 = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t2.datos.clave).toBe(t.datos.clave);
    expect(
      (await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } })).datosCifrados,
    ).toBeNull();
    const fin = await pc('POST', `/tareas/${t2.id}/fin`, nuevo.llave, {
      resultado: { mensaje: 'Netflix aceptó la contraseña nueva.' },
      sesion: SESION,
    });
    expect(fin.cuerpo, JSON.stringify(fin.cuerpo)).toEqual({ ok: true });
    expect(await claveCuenta()).toBe(t.datos.clave);
  });

  it('Netflix: el cliente pide «Cambiar contraseña»; NV ACCESS la cambia con la NVPN del país del correo', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const { servicioId } = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.alDia },
      select: { servicioId: true },
    });
    await ctx.prisma.servicio.update({
      where: { id: servicioId },
      data: { nombre: 'Netflix Premium' },
    });
    const alta = await e.operador.post('/cuentas', {
      servicioId,
      usuario: 'diazlinda5873+adrian.salvadore2.co@outlook.com',
      clave: 'Gamix9090',
      perfiles: 1,
      modo: 'completa',
      facturaEn: FACTURA_AL_DIA,
    });
    expect(alta.estado, JSON.stringify(alta.cuerpo)).toBe(201);
    const cuentaId = alta.cuerpo.id as string;
    const perfil = await ctx.prisma.perfilCuenta.findFirstOrThrow({ where: { cuentaId } });
    const cliente = await conectar(ctx, 'cliente');
    const ficha = await ctx.prisma.cliente.create({
      data: { nombre: 'Adrian Salvador', usuarioId: cliente.usuario.id },
    });
    const sus = await ctx.prisma.suscripcion.create({
      data: {
        clienteId: ficha.id,
        planId: e.planId,
        moneda: 'USD',
        estado: 'activa',
        venceEn: new Date(Date.now() + 20 * DIA_MS),
      },
    });
    const suscripcionId = sus.id;
    const asignar = await e.operador.post(`/cuentas/${cuentaId}/perfiles/${perfil.id}/asignar`, {
      suscripcionId,
    });
    expect(asignar.estado, JSON.stringify(asignar.cuerpo)).toBe(201);
    await ctx.prisma.suscripcion.update({
      where: { id: suscripcionId },
      data: { estado: 'activa' },
    });

    const lista = await cliente.n.get('/mi/perfiles');
    const mio = lista.cuerpo.find(
      (p: { suscripcionId: string }) => p.suscripcionId === suscripcionId,
    );
    expect(mio.cambiaClave).toBe(true);
    const ruta = `/mi/perfiles/${suscripcionId}/cambiar-clave`;
    expect((await cliente.n.get(ruta)).cuerpo.estado).toBeNull();
    const pedido = await cliente.n.post(ruta, {});
    expect(pedido.estado, JSON.stringify(pedido.cuerpo)).toBe(200);
    expect(pedido.cuerpo.estado).toBe('en_cola');
    // Otro toque mientras está en curso no pide otro cambio.
    await cliente.n.post(ruta, {});
    expect(await ctx.prisma.tareaRobot.count({ where: { cuentaId, tipo: 'cambiar_clave' } })).toBe(
      1,
    );
    // Otro cliente no puede pedirlo sobre esa suscripción.
    const otro = await conectar(ctx, 'cliente');
    expect((await otro.n.post(ruta, {})).estado).toBe(404);

    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t).toMatchObject({ tipo: 'cambiar_clave', plataforma: 'netflix', pais: 'CO' });
    expect(t.porEnlace).toBe(true);
    expect((await cliente.n.get(ruta)).cuerpo.estado).toBe('trabajando');
    // NV ACCESS usó la clave que sugirió la web: el panel guarda esa.
    const fin = await pc('POST', `/tareas/${t.id}/fin`, nuevo.llave, {
      resultado: {
        mensaje: 'Netflix guardó la contraseña nueva.',
        claveNueva: 'Sugerida-Web-2026x',
      },
      sesion: SESION,
    });
    expect(fin.cuerpo, JSON.stringify(fin.cuerpo)).toEqual({ ok: true });
    expect((await cliente.n.get(ruta)).cuerpo.estado).toBe('lista');
    const cuenta = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: cuentaId } });
    expect(cifrador.descifrar(cuenta.claveCifrada, contextoClave(cuentaId))).toBe(
      'Sugerida-Web-2026x',
    );

    // Hasta 10 cambios al día por cuenta, sumando a todos los que la piden.
    await ctx.prisma.tareaRobot.createMany({
      data: Array.from({ length: 8 }, () => ({
        cuentaId,
        plataforma: 'netflix',
        tipo: 'cambiar_clave',
        estado: 'lista',
      })),
    });
    const decimo = await cliente.n.post(ruta, {});
    expect(decimo.estado, JSON.stringify(decimo.cuerpo)).toBe(200);
    await ctx.prisma.tareaRobot.updateMany({
      where: { cuentaId, estado: 'en_cola' },
      data: { estado: 'lista' },
    });
    const once = await cliente.n.post(ruta, {});
    expect(once.estado).toBe(429);
    expect(once.cuerpo.error.codigo).toBe('DEMASIADOS_CAMBIOS');
  });

  it('Netflix: «Ya la cambié yo» marca el cambio a mano y guarda la clave que quedó', async () => {
    const e = await escenario();
    const { servicioId } = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.alDia },
      select: { servicioId: true },
    });
    await ctx.prisma.servicio.update({
      where: { id: servicioId },
      data: { nombre: 'Netflix Premium' },
    });
    const alta = await e.operador.post('/cuentas', {
      servicioId,
      usuario: 'diazlinda5873+laura.pastor.co@outlook.com',
      clave: 'Vieja-Clave-1',
      perfiles: 1,
      modo: 'completa',
      facturaEn: FACTURA_AL_DIA,
    });
    expect(alta.estado, JSON.stringify(alta.cuerpo)).toBe(201);
    const cuentaId = alta.cuerpo.id as string;
    const perfil = await ctx.prisma.perfilCuenta.findFirstOrThrow({ where: { cuentaId } });
    const cliente = await conectar(ctx, 'cliente');
    const ficha = await ctx.prisma.cliente.create({
      data: { nombre: 'Laura Pastor', usuarioId: cliente.usuario.id },
    });
    const sus = await ctx.prisma.suscripcion.create({
      data: {
        clienteId: ficha.id,
        planId: e.planId,
        moneda: 'USD',
        estado: 'activa',
        venceEn: new Date(Date.now() + 20 * DIA_MS),
      },
    });
    const suscripcionId = sus.id;
    const asignar = await e.operador.post(`/cuentas/${cuentaId}/perfiles/${perfil.id}/asignar`, {
      suscripcionId,
    });
    expect(asignar.estado, JSON.stringify(asignar.cuerpo)).toBe(201);

    const claveCuenta = async () =>
      cifrador.descifrar(
        (await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: cuentaId } }))
          .claveCifrada,
        contextoClave(cuentaId),
      );

    const ruta = `/mi/perfiles/${suscripcionId}/cambiar-clave`;
    // Marca con una clave distinta: queda «lista» y el panel guarda esa clave.
    const hecho = await cliente.n.post(`${ruta}/hecho`, { clave: 'Nueva-A-Mano-9' });
    expect(hecho.estado, JSON.stringify(hecho.cuerpo)).toBe(200);
    expect(hecho.cuerpo.estado).toBe('lista');
    expect(await claveCuenta()).toBe('Nueva-A-Mano-9');
    expect((await cliente.n.get(ruta)).cuerpo.estado).toBe('lista');

    // Marca sin clave: sigue «lista» y conserva la última clave guardada.
    const otra = await cliente.n.post(`${ruta}/hecho`, {});
    expect(otra.estado, JSON.stringify(otra.cuerpo)).toBe(200);
    expect(otra.cuerpo.estado).toBe('lista');
    expect(await claveCuenta()).toBe('Nueva-A-Mano-9');

    // Otro cliente no puede marcarla sobre esa suscripción.
    const otroCliente = await conectar(ctx, 'cliente');
    expect((await otroCliente.n.post(`${ruta}/hecho`, {})).estado).toBe(404);
  });

  it('NV Cuentas: «Unir al plan» de Spotify lleva a NV ACCESS el correo y la clave del miembro (solo NV ACCESS)', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const c = (await pc('GET', '/cuentas?correo=disney1@serviciosnat.com', nuevo.llave)).cuerpo
      .cuenta;
    const [titular, miembro] = c.perfilesPanel;
    const pedir = (perfilId: string) =>
      pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
        tipo: 'unir_plan',
        perfilId,
        nombreWeb: 'Fran Ruiz',
      });
    // Disney+ no tiene planes que unir.
    expect((await pedir(miembro.perfilId)).cuerpo.error.codigo).toBe('SOLO_SPOTIFY');
    const servicio = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.alDia },
      select: { servicioId: true },
    });
    await ctx.prisma.servicio.update({
      where: { id: servicio.servicioId },
      data: { nombre: 'Spotify Premium' },
    });
    await ctx.prisma.cuentaServicio.update({ where: { id: e.alDia }, data: { modo: 'perfiles' } });
    // El cupo 1 es la principal, no un miembro.
    expect((await pedir(titular.perfilId)).cuerpo.error.codigo).toBe('NO_ES_MIEMBRO');
    // Sin el correo y la clave de Spotify del cliente no se puede.
    expect((await pedir(miembro.perfilId)).cuerpo.error.codigo).toBe('SIN_DATOS_MIEMBRO');
    await ctx.prisma.perfilCuenta.update({
      where: { id: miembro.perfilId },
      data: {
        usuarioMiembroCifrado: cifrador.cifrar(
          'fran.druiz10+1@gmail.com',
          contextoMiembro(miembro.perfilId),
        ),
        claveMiembroCifrada: cifrador.cifrar(
          'Clave-Del-Cliente-1',
          contextoClaveMiembro(miembro.perfilId),
        ),
      },
    });
    const pedido = await pedir(miembro.perfilId);
    expect(pedido.estado, JSON.stringify(pedido.cuerpo)).toBe(200);
    expect(pedido.cuerpo.tarea).toMatchObject({ tipo: 'unir_plan', detalle: 'Fran Ruiz' });
    // La clave del cliente nunca sale en la respuesta de NV Cuentas.
    expect(JSON.stringify(pedido.cuerpo)).not.toContain('Clave-Del-Cliente-1');
    // El panel (NV Streaming) no la pide: es solo de NV ACCESS.
    const panel = await e.operador.post(`/gestion-automatica/spotify/cuentas/${e.alDia}/tareas`, {
      tipo: 'unir_plan',
      perfilId: miembro.perfilId,
    });
    expect(panel.estado).toBe(400);
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t.tipo).toBe('unir_plan');
    expect(t.datos).toMatchObject({
      miembroCorreo: 'fran.druiz10+1@gmail.com',
      miembroClave: 'Clave-Del-Cliente-1',
    });
    const fin = await pc('POST', `/tareas/${t.id}/fin`, nuevo.llave, {
      resultado: {
        mensaje: '«Fran Ruiz» quedó unido al plan (India): la principal ahora tiene 3/3 en uso.',
      },
      sesion: SESION,
    });
    expect(fin.cuerpo, JSON.stringify(fin.cuerpo)).toEqual({ ok: true });
    const lista = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } });
    expect(lista.estado).toBe('lista');
    expect(lista.datosCifrados).toBeNull();
  });

  it('NV Cuentas: «Flujo grabado» lleva a NV ACCESS la cuenta (correo y clave) para repetir los pasos', async () => {
    const e = await escenario();
    const nuevo = await vincular(e.admin, 'PC con NV ACCESS', 'nv_access');
    const pedido = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'flujo',
      nombre: 'Revisar dispositivos',
    });
    expect(pedido.estado, JSON.stringify(pedido.cuerpo)).toBe(200);
    expect(pedido.cuerpo.tarea).toMatchObject({ tipo: 'flujo', detalle: 'Revisar dispositivos' });
    // El panel no la pide: los pasos viven en NV ACCESS.
    const panel = await e.operador.post(`/gestion-automatica/disney/cuentas/${e.alDia}/tareas`, {
      tipo: 'flujo',
      nombre: 'Revisar dispositivos',
    });
    expect(panel.estado).toBe(400);
    // Sin nombre no se pide.
    const sinNombre = await pc('POST', `/cuentas/${e.alDia}/tareas`, nuevo.llave, {
      tipo: 'flujo',
      nombre: ' ',
    });
    expect(sinNombre.estado).toBe(400);
    const t = (await pc('POST', '/tomar', nuevo.llave)).cuerpo.tarea;
    expect(t).toMatchObject({ tipo: 'flujo', correo: 'disney1@serviciosnat.com' });
    expect(typeof t.clave).toBe('string');
    const fin = await pc('POST', `/tareas/${t.id}/fin`, nuevo.llave, {
      resultado: { mensaje: 'Flujo «Revisar dispositivos»: 6 de 6 pasos hechos.' },
      sesion: SESION,
    });
    expect(fin.cuerpo, JSON.stringify(fin.cuerpo)).toEqual({ ok: true });
    expect((await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } })).estado).toBe(
      'lista',
    );
  });

  it('/tomar con enCurso: hasta 3 a la vez, nunca dos de la misma cuenta', async () => {
    const e = await escenario();
    const { llave } = await vincular(e.admin, 'PC de Nathan');
    const { servicioId } = await ctx.prisma.cuentaServicio.findUniqueOrThrow({
      where: { id: e.alDia },
    });
    const otra = async (usuario: string) =>
      (
        await e.operador.post('/cuentas', {
          servicioId,
          usuario,
          clave: 'Clave-Disney-1',
          perfiles: 2,
          facturaEn: FACTURA_AL_DIA,
        })
      ).cuerpo.id as string;
    const c3 = await otra('disney3@serviciosnat.com');
    const c4 = await otra('disney4@serviciosnat.com');
    const pedir = async (cuenta: string, tipo: string) =>
      expect(
        (await e.operador.post(`/gestion-automatica/disney/cuentas/${cuenta}/tareas`, { tipo }))
          .estado,
      ).toBe(202);
    await pedir(e.alDia, 'cerrar_sesiones');
    await pedir(e.alDia, 'revisar');
    await pedir(e.fallida, 'revisar');
    await pedir(c3, 'revisar');
    await pedir(c4, 'revisar');
    const tomar = async (enCurso: string[]) =>
      (await pc('POST', '/tomar', llave, { enCurso })).cuerpo.tarea as {
        id: string;
        correo: string;
        tipo: string;
      } | null;

    const t1 = await tomar([]);
    expect(t1?.correo).toBe('disney1@serviciosnat.com');
    // La segunda de disney1 espera: se salta a la siguiente cuenta.
    const t2 = await tomar([t1!.id]);
    expect(t2?.correo).toBe('disney2@serviciosnat.com');
    const t3 = await tomar([t1!.id, t2!.id]);
    expect(t3?.correo).toBe('disney3@serviciosnat.com');
    // Ya hace 3: no recibe más aunque haya cola.
    expect(await tomar([t1!.id, t2!.id, t3!.id])).toBeNull();
    expect(await ctx.prisma.tareaRobot.count({ where: { estado: 'trabajando' } })).toBe(3);

    // Termina la de disney1: ahora sí le toca su segunda tarea (es la más vieja libre).
    const fin = await pc('POST', `/tareas/${t1!.id}/fin`, llave, {
      resultado: { mensaje: 'Listo.' },
      sesion: SESION,
    });
    expect(fin.cuerpo, JSON.stringify(fin.cuerpo)).toEqual({ ok: true });
    const t4 = await tomar([t2!.id, t3!.id]);
    expect(t4?.correo).toBe('disney1@serviciosnat.com');
    expect(t4?.tipo).toBe('revisar');

    // La PC se reinició y ya no hace t2 ni t3: esas quedan con aviso y sigue con disney4.
    const t5 = await tomar([t4!.id]);
    expect(t5?.correo).toBe('disney4@serviciosnat.com');
    const cortadas = await ctx.prisma.tareaRobot.findMany({
      where: { id: { in: [t2!.id, t3!.id] } },
    });
    expect(cortadas.map((t) => t.estado)).toEqual(['error', 'error']);

    // Un programa viejo (sin cuerpo) sigue con una sola a la vez.
    expect((await pc('POST', '/tomar', llave)).cuerpo.tarea).toBeNull();
    expect(await ctx.prisma.tareaRobot.count({ where: { estado: 'trabajando' } })).toBe(0);
    // Más de 3 en curso no es un pedido válido.
    const ids = [t1!.id, t2!.id, t3!.id, t4!.id];
    expect((await pc('POST', '/tomar', llave, { enCurso: ids })).estado).toBe(400);
  });

  it('/tomar es atómico: varias PCs a la vez nunca reciben la misma tarea', async () => {
    const e = await escenario();
    const llaves: string[] = [];
    for (let i = 0; i < 6; i++) llaves.push((await vincular(e.admin, `PC ${i + 1}`)).llave);
    const url = (id: string) => `/gestion-automatica/disney/cuentas/${id}/tareas`;
    await e.operador.post(url(e.alDia), { tipo: 'revisar' });
    await e.operador.post(url(e.alDia), { tipo: 'cerrar_sesiones' });
    await e.operador.post(url(e.fallida), { tipo: 'revisar' });
    await e.operador.post(url(e.fallida), { tipo: 'cerrar_sesiones' });

    const r = await Promise.all(llaves.map((l) => pc('POST', '/tomar', l)));
    const ids = r.map((x) => x.cuerpo.tarea?.id).filter(Boolean);
    // Una por cuenta: las otras dos esperan a que termine la de su cuenta.
    expect(ids).toHaveLength(2);
    const tareas = await ctx.prisma.tareaRobot.findMany({ where: { estado: 'trabajando' } });
    expect(new Set(tareas.map((t) => t.cuentaId)).size).toBe(2);
    expect(new Set(tareas.map((t) => t.robotPcId)).size).toBe(2);
  });

  it('ya no existen la salida, el proxy, el país ni la pantalla en vivo del servidor', async () => {
    const e = await escenario();
    expect(
      (await e.operador.put('/gestion-automatica/disney/salida', { salida: 'casa' })).estado,
    ).toBe(404);
    expect((await e.operador.post('/gestion-automatica/disney/salida/probar')).estado).toBe(404);
    expect((await e.operador.put('/gestion-automatica/disney/config', { pais: 'us' })).estado).toBe(
      404,
    );
    const id = '00000000-0000-4000-8000-000000000000';
    expect((await e.operador.get(`/gestion-automatica/tareas/${id}/pantalla`)).estado).toBe(404);
    // El servidor no toma tareas: quedan en cola hasta que una PC las pida.
    await e.operador.post(`/gestion-automatica/disney/cuentas/${e.alDia}/tareas`, {
      tipo: 'revisar',
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(await ctx.prisma.tareaRobot.count({ where: { estado: 'en_cola' } })).toBeGreaterThan(0);
  });
});
