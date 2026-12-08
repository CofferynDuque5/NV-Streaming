import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Cifrador } from '../../src/comun/cripto.js';
import { contextoClave, contextoPin } from '../../src/cuentas/cuentas.service.js';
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
    expect((await e.operador.get('/gestion-automatica/spotify')).estado).toBe(400);

    const { llave } = await vincular(e.admin, 'PC de Nathan');
    expect((await e.operador.post('/gestion-automatica/disney/revisar', {})).estado).toBe(202);
    const segun = (t: { correo: string }) =>
      t.correo === 'disney1@serviciosnat.com'
        ? { lectura: lectura('al_dia', FACTURA_NUEVA) }
        : { lectura: lectura('pago_fallido', enDias(21)) };
    await hacer(llave, segun);
    await hacer(llave, segun);
    expect((await pc('POST', '/tomar', llave)).cuerpo).toEqual({ tarea: null });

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
    expect(f1.comparacion.map((x) => x.resultado)).toEqual(['otro_nombre', 'otro_nombre']);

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
    const recibidas: { tipo: string; datos: object; pines: object[] }[] = [];
    for (let i = 0; i < pedidos.length; i++) {
      recibidas.push(
        (await hacer(llave, () => ({ perfiles: [{ nombre: 'Ana TV', conPin: true }] }))) as never,
      );
    }
    expect(recibidas.map((t) => t.tipo)).toEqual(pedidos.map((p) => p.tipo));
    expect(recibidas[0]!.datos).toEqual({ clave: 'Nueva-Disney-77' });
    expect(recibidas[3]!.datos).toMatchObject({ pin: '4321', nombreWeb: 'Ana TV' });
    // Ya con el PIN guardado, la PC lo recibe para entrar a ese perfil.
    expect(recibidas[4]!.pines).toEqual([{ nombre: 'Ana TV', pin: '4321' }]);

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
    expect((await pc('POST', '/tomar', llave)).cuerpo).toEqual({ tarea: null });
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
    expect((await pc('POST', '/tomar', llave)).cuerpo).toEqual({ tarea: null });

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
    expect((await pc('POST', '/tomar', viejo.llave)).cuerpo).toEqual({ tarea: null });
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
    expect((await pc('POST', '/tomar', viejo.llave)).cuerpo).toEqual({ tarea: null });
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
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    const tareas = await ctx.prisma.tareaRobot.findMany();
    expect(tareas.every((t) => t.estado === 'trabajando' && t.robotPcId)).toBe(true);
    expect(new Set(tareas.map((t) => t.robotPcId)).size).toBe(4);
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
