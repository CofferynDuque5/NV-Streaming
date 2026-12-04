import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cifrador } from '../../src/comun/cripto.js';
import { contextoClave, contextoPin } from '../../src/cuentas/cuentas.service.js';
import type { AdaptadorPlataforma, PaginasCuenta } from '../../src/robot/adaptador.js';
import { GestionAutomaticaService } from '../../src/robot/gestion-automatica.service.js';
import { ErrorCuenta, type Navegante } from '../../src/robot/navegante.js';
import { RobotPlataformas } from '../../src/robot/robot-plataformas.js';
import { tunelCasa } from '../../src/robot/salida-robot.js';
import { RobotSpotify } from '../../src/codigos/robot-spotify.js';
import { conectar, type Contexto, crearContexto, limpiar, prepararCatalogo } from './ayudas.js';

let ctx: Contexto;
let robot: RobotPlataformas;
let servicio: GestionAutomaticaService;
let cifrador: Cifrador;
beforeAll(async () => {
  ctx = await crearContexto();
  robot = ctx.app.get(RobotPlataformas);
  servicio = ctx.app.get(GestionAutomaticaService);
  cifrador = ctx.app.get(Cifrador);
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
  url: 'www.disneyplus.com/account',
  textos: [],
  en: new Date().toISOString(),
};
const navegante = {
  diagnostico: async () => diag,
  error: async (motivo: 'NO_SE_PUDO', mensaje: string) => new ErrorCuenta(motivo, mensaje, diag),
} as unknown as Navegante;

/** Disney+ falso: guarda lo que el robot «hizo» en la plataforma. */
function disneyFalso(textoCuenta: Record<string, string>) {
  const web = {
    perfiles: [
      { nombre: 'Ana', conPin: false as boolean | null },
      { nombre: 'Luis', conPin: false as boolean | null },
    ],
    clave: '',
    cerradas: 0,
  };
  const a: AdaptadorPlataforma = {
    plataforma: 'disney',
    nombre: 'Disney+',
    entrar: async () => undefined,
    leer: async (_n, d): Promise<PaginasCuenta> => ({
      textoCuenta: textoCuenta[d.correo] ?? '',
      perfiles: web.perfiles.map((p) => ({ ...p })),
      dispositivos: null,
    }),
    perfiles: async () => web.perfiles.map((p) => ({ ...p })),
    cambiarClave: async (_n, _d, clave) => {
      web.clave = clave;
    },
    cerrarSesiones: async () => {
      web.cerradas++;
    },
    crearPerfil: async (_n, _d, nombre) => {
      web.perfiles.push({ nombre, conPin: false });
    },
    editarPerfil: async (_n, _d, antes, nombre) => {
      const p = web.perfiles.find((x) => x.nombre === antes);
      if (p) p.nombre = nombre;
    },
    borrarPerfil: async (_n, _d, nombre) => {
      web.perfiles = web.perfiles.filter((x) => x.nombre !== nombre);
    },
    ponerPin: async (_n, _d, nombre) => {
      const p = web.perfiles.find((x) => x.nombre === nombre);
      if (p) p.conPin = true;
    },
    quitarPin: async (_n, _d, nombre) => {
      const p = web.perfiles.find((x) => x.nombre === nombre);
      if (p) p.conPin = false;
    },
  };
  const trabajar = vi.spyOn(robot, 'trabajar').mockImplementation(async (p, fn) => {
    const resultado = await fn(a, navegante);
    return { resultado, sesion: JSON.stringify({ cookies: [{ name: 's', value: p.tareaId }] }) };
  }) as unknown as ReturnType<typeof vi.fn>;
  return { web, trabajar };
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
const MESES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];
const largaEs = (iso: string) => {
  const [a, m, d] = iso.split('-').map(Number);
  return `${d} de ${MESES[m! - 1]} de ${a}`;
};
const cortaEs = (iso: string) => iso.split('-').reverse().join('/');
const FACTURA_AL_DIA = enDias(20);
const FACTURA_FALLIDA = enDias(18);
const FACTURA_NUEVA = enDias(25);

async function esperarFin() {
  for (let i = 0; i < 200; i++) {
    const n = await ctx.prisma.tareaRobot.count({
      where: { estado: { in: ['en_cola', 'trabajando', 'esperando_ayuda'] } },
    });
    if (n === 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Las tareas del robot no terminaron');
}

describe('gestión automática de Disney+', () => {
  it('revisa: solo actualiza la fecha si está al día, y compara los perfiles', async () => {
    const e = await escenario();
    const lista = await e.ventas.get('/gestion-automatica/disney');
    expect(lista.estado).toBe(403);
    const vista = await e.operador.get('/gestion-automatica/disney');
    expect(vista.estado).toBe(200);
    expect(vista.cuerpo.cuentas).toHaveLength(2);
    expect(JSON.stringify(vista.cuerpo)).not.toContain('disney1@');
    expect((await e.operador.get('/gestion-automatica/prime')).cuerpo.cuentas).toHaveLength(0);
    expect((await e.operador.get('/gestion-automatica/netflix')).estado).toBe(400);

    const { trabajar } = disneyFalso({
      'disney1@serviciosnat.com': `Cuenta\nDisney+ Premium (mensual)\nPróxima fecha de facturación: ${largaEs(FACTURA_NUEVA)}`,
      'disney2@serviciosnat.com': `Disney+ Estándar\nHay un problema con tu pago. Actualiza tu método de pago.\nPróximo pago: ${cortaEs(enDias(21))}`,
    });
    expect((await e.operador.post('/gestion-automatica/disney/revisar', {})).estado).toBe(202);
    await esperarFin();
    expect(trabajar).toHaveBeenCalledTimes(2);

    const c1 = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(c1.facturaEn?.toISOString().slice(0, 10)).toBe(FACTURA_NUEVA);
    const c2 = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.fallida } });
    expect(c2.facturaEn?.toISOString().slice(0, 10)).toBe(FACTURA_FALLIDA);
    expect(c2.estado).toBe('activa');

    const despues = await e.operador.get('/gestion-automatica/disney');
    const f1 = despues.cuerpo.cuentas.find((c: { cuentaId: string }) => c.cuentaId === e.alDia);
    const f2 = despues.cuerpo.cuentas.find((c: { cuentaId: string }) => c.cuentaId === e.fallida);
    expect(f1.ultimaRevision.fechaAplicada).toBe(true);
    expect(f1.ultimaRevision.fechaAnterior).toBe(FACTURA_AL_DIA);
    expect(f1.conSesion).toBe(true);
    expect(f2.ultimaRevision.lectura.situacion).toBe('pago_fallido');
    expect(f2.ultimaRevision.fechaAplicada).toBe(false);
    // Los perfiles del panel se llaman «Perfil 1», «Perfil 2»: no coinciden con Ana y Luis.
    expect(f1.comparacion.map((x: { resultado: string }) => x.resultado)).toEqual([
      'otro_nombre',
      'otro_nombre',
    ]);

    // Revisar otra vez la misma fecha no la vuelve a «aplicar».
    await e.operador.post('/gestion-automatica/disney/revisar', { cuentaIds: [e.alDia] });
    await esperarFin();
    const otra = await e.operador.get('/gestion-automatica/disney');
    expect(
      otra.cuerpo.cuentas.find((c: { cuentaId: string }) => c.cuentaId === e.alDia).ultimaRevision
        .fechaAplicada,
    ).toBe(false);

    // La sesión se guarda cifrada.
    const ses = await ctx.prisma.sesionRobot.findUniqueOrThrow({ where: { cuentaId: e.alDia } });
    expect(ses.sesionCifrada).not.toContain('cookies');
  });

  it('cambia la clave, el nombre y el PIN en la web y en el panel, con aviso y sin secretos', async () => {
    const e = await escenario();
    const { web } = disneyFalso({});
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

    for (const cuerpo of [
      { tipo: 'cambiar_clave', clave: 'Nueva-Disney-77' },
      { tipo: 'cerrar_sesiones' },
      { tipo: 'editar_perfil', nombreWeb: 'Ana', nombre: 'Ana TV', perfilId: perfiles[0]!.id },
      { tipo: 'poner_pin', nombreWeb: 'Ana TV', pin: '4321', perfilId: perfiles[0]!.id },
      { tipo: 'crear_perfil', nombre: 'Pedro' },
      { tipo: 'borrar_perfil', nombreWeb: 'Luis' },
    ]) {
      const r = await e.operador.post(url, cuerpo);
      expect(r.estado).toBe(202);
    }
    await esperarFin();

    const tareas = await ctx.prisma.tareaRobot.findMany({ orderBy: { creadoEn: 'asc' } });
    expect(
      tareas.map((t) => [t.tipo, t.estado]),
      JSON.stringify(tareas.map((t) => [t.tipo, t.mensaje, t.creadoEn])),
    ).toEqual([
      ['cambiar_clave', 'lista'],
      ['cerrar_sesiones', 'lista'],
      ['editar_perfil', 'lista'],
      ['poner_pin', 'lista'],
      ['crear_perfil', 'lista'],
      ['borrar_perfil', 'lista'],
    ]);
    // La clave y el PIN pedidos no quedan guardados en la tarea.
    expect(tareas.every((t) => t.datosCifrados === null)).toBe(true);

    expect(web.clave).toBe('Nueva-Disney-77');
    expect(web.cerradas).toBe(1);
    expect(web.perfiles).toEqual([
      { nombre: 'Ana TV', conPin: true },
      { nombre: 'Pedro', conPin: false },
    ]);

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

  it('si el robot falla, el panel queda igual y se ve el motivo', async () => {
    const e = await escenario();
    vi.spyOn(robot, 'trabajar').mockRejectedValue(
      new ErrorCuenta(
        'CLAVE_INCORRECTA',
        'Disney+ dice que la contraseña de la web es incorrecta.',
      ),
    );
    await ctx.prisma.sesionRobot.create({
      data: { cuentaId: e.alDia, plataforma: 'disney', sesionCifrada: 'x' },
    });
    await e.operador.post(`/gestion-automatica/disney/cuentas/${e.alDia}/tareas`, {
      tipo: 'cambiar_clave',
    });
    await esperarFin();
    const t = await ctx.prisma.tareaRobot.findFirstOrThrow();
    expect(t.estado).toBe('error');
    expect(t.mensaje).toContain('incorrecta');
    expect(t.datosCifrados).toBeNull();
    const cuenta = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(cifrador.descifrar(cuenta.claveCifrada, contextoClave(cuenta.id))).toBe(
      'Clave-Disney-1',
    );
    // Con la clave mala, la sesión guardada tampoco sirve.
    expect(await ctx.prisma.sesionRobot.count()).toBe(0);
  });

  it('cancela una tarea en cola y guarda el país', async () => {
    const e = await escenario();
    // El robot se queda «trabajando» en la primera para que la segunda espere en cola.
    let soltar: () => void = () => undefined;
    vi.spyOn(robot, 'trabajar').mockImplementation(
      () =>
        new Promise((_, no) => {
          soltar = () => no(new ErrorCuenta('NO_SE_PUDO', 'Prueba'));
        }),
    );
    const url = `/gestion-automatica/disney/cuentas/${e.alDia}/tareas`;
    await e.operador.post(url, { tipo: 'cerrar_sesiones' });
    await e.operador.post(url, { tipo: 'revisar' });
    const enCola = await ctx.prisma.tareaRobot.findFirstOrThrow({ where: { tipo: 'revisar' } });
    const r = await e.operador.post(`/gestion-automatica/tareas/${enCola.id}/cancelar`);
    expect(r.estado).toBe(200);
    expect(
      (await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: enCola.id } })).estado,
    ).toBe('cancelada');
    soltar();
    await esperarFin();

    expect((await e.ventas.put('/gestion-automatica/disney/config', { pais: 'us' })).estado).toBe(
      403,
    );
    expect(
      (await e.operador.put('/gestion-automatica/disney/config', { pais: 'usa' })).estado,
    ).toBe(400);
    const p = await e.operador.put('/gestion-automatica/disney/config', { pais: 'US' });
    expect(p.estado).toBe(200);
    expect(p.cuerpo.pais).toBe('us');
    // Sin ayuda pendiente, la pantalla no existe.
    expect(
      (await e.operador.get(`/gestion-automatica/tareas/${enCola.id}/pantalla`)).cuerpo.error
        .codigo,
    ).toBe('SIN_AYUDA');
  });

  it('elige por dónde sale el robot: proxy, tu internet o el servidor', async () => {
    const e = await escenario();
    const ruta = '/gestion-automatica/disney/salida';
    expect((await e.ventas.put(ruta, { salida: 'casa' })).estado).toBe(403);
    expect((await e.operador.put(ruta, { salida: 'vpn' })).estado).toBe(400);
    const r = await e.operador.put(ruta, { salida: 'casa' });
    expect(r.estado).toBe(200);
    expect(r.cuerpo.salida).toBe('casa');
    // Prime sigue por el proxy.
    expect((await e.operador.get('/gestion-automatica/prime')).cuerpo.salida).toBe('proxy');

    const spotify = ctx.app.get(RobotSpotify);
    const entornos: NodeJS.ProcessEnv[] = [];
    vi.spyOn(spotify, 'probarProxy').mockImplementation(async (entorno) => {
      entornos.push(entorno);
      return { ip: '190.1.2.3', pais: 'co' };
    });
    const prueba = await e.operador.post(`${ruta}/probar`);
    expect(prueba.cuerpo).toEqual({ ok: true, ip: '190.1.2.3', pais: 'co', error: null });
    expect(entornos[0]).toMatchObject({ SPOTIFY_PROXY: tunelCasa(), ROBOT_SALIDA: 'casa' });

    await e.operador.put(ruta, { salida: 'servidor' });
    await e.operador.post(`${ruta}/probar`);
    expect(entornos[1]).toMatchObject({ SPOTIFY_PROXY: '', ROBOT_SALIDA: 'servidor' });
    const auditado = await ctx.prisma.auditoria.count({
      where: { accion: 'robot.salida_guardada' },
    });
    expect(auditado).toBe(2);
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

  it('Robot en tu PC: la PC vinculada toma la tarea, la hace y el panel guarda el cambio', async () => {
    const e = await escenario();
    const trabajar = vi.spyOn(robot, 'trabajar');
    const pc = async (metodo: string, ruta: string, llave: string | null, cuerpo?: unknown) => {
      const r = await ctx.app.inject({
        method: metodo as 'GET',
        url: `/api/v1/robot-pc${ruta}`,
        headers: llave ? { 'x-nv-robot-pc': llave } : {},
        ...(cuerpo === undefined ? {} : { payload: cuerpo as object }),
      });
      return { estado: r.statusCode, cuerpo: r.body ? r.json() : null };
    };

    // Vincular una PC pide permiso para ver claves; la llave sale una sola vez.
    expect((await e.ventas.post('/gestion-automatica/pcs', { nombre: 'PC' })).estado).toBe(403);
    const v = await e.admin.post('/gestion-automatica/pcs', { nombre: 'PC de Nathan' });
    expect(v.estado).toBe(201);
    const llave = v.cuerpo.llave as string;
    expect(llave).toMatch(/^nvpc_/);
    const guardada = await ctx.prisma.robotPc.findFirstOrThrow();
    expect(guardada.llaveHash).not.toContain(llave);
    expect((await pc('POST', '/tomar', null)).estado).toBe(401);
    expect((await pc('POST', '/tomar', 'nvpc_' + 'x'.repeat(43))).estado).toBe(401);
    expect((await pc('GET', '/yo', llave)).cuerpo).toEqual({ nombre: 'PC de Nathan' });

    // Disney+ trabaja en la PC: el servidor no toma sus tareas.
    expect(
      (await e.operador.put('/gestion-automatica/disney/salida', { salida: 'pc' })).cuerpo.salida,
    ).toBe('pc');
    const url = `/gestion-automatica/disney/cuentas/${e.alDia}/tareas`;
    await e.operador.post(url, { tipo: 'cambiar_clave', clave: 'Nueva-Clave-123' });
    await new Promise((r) => setTimeout(r, 100));
    expect(trabajar).not.toHaveBeenCalled();

    const t = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    expect(t).toMatchObject({
      plataforma: 'disney',
      tipo: 'cambiar_clave',
      correo: 'disney1@serviciosnat.com',
      clave: 'Clave-Disney-1',
      datos: { clave: 'Nueva-Clave-123' },
    });
    let lista = (await e.operador.get('/gestion-automatica/disney')).cuerpo;
    expect(lista.pcs).toEqual([
      expect.objectContaining({ nombre: 'PC de Nathan', conectada: true }),
    ]);
    const enLista = lista.cuentas.find((c: { cuentaId: string }) => c.cuentaId === e.alDia)
      .tareas[0];
    expect(enLista).toMatchObject({ estado: 'trabajando', enPc: 'PC de Nathan' });

    await pc('POST', `/tareas/${t.id}/ayuda`, llave, { mensaje: 'Resuelve el captcha.' });
    let fila = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } });
    expect(fila.estado).toBe('esperando_ayuda');
    expect(fila.mensaje).toContain('PC de Nathan');
    await pc('POST', `/tareas/${t.id}/seguir`, llave);

    // La clave que queda es la pedida, aunque la PC diga otra.
    const fin = await pc('POST', `/tareas/${t.id}/fin`, llave, {
      resultado: { mensaje: 'Contraseña cambiada.', claveNueva: 'Otra-Clave-999' },
      sesion: JSON.stringify({ cookies: [], origins: [] }),
    });
    expect(fin.cuerpo).toEqual({ ok: true });
    fila = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t.id } });
    expect(fila.estado).toBe('lista');
    expect(fila.datosCifrados).toBeNull();
    const cuenta = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.alDia } });
    expect(cifrador.descifrar(cuenta.claveCifrada, contextoClave(e.alDia))).toBe('Nueva-Clave-123');
    expect(await ctx.prisma.sesionRobot.count({ where: { cuentaId: e.alDia } })).toBe(1);
    expect((await pc('POST', '/tomar', llave)).cuerpo).toEqual({ tarea: null });

    // Cancelada desde el panel: la PC lo ve y lo que avise ya no cuenta.
    await e.operador.post(url, { tipo: 'revisar' });
    const t2 = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    expect((await e.operador.post(`/gestion-automatica/tareas/${t2.id}/cancelar`)).estado).toBe(
      200,
    );
    expect((await pc('GET', `/tareas/${t2.id}/estado`, llave)).cuerpo).toEqual({ sigue: false });
    expect(
      (await pc('POST', `/tareas/${t2.id}/fin`, llave, { error: { motivo: 'X', mensaje: 'x' } }))
        .cuerpo,
    ).toEqual({ ok: false });
    expect((await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t2.id } })).estado).toBe(
      'cancelada',
    );

    // Si la PC pide otra sin terminar la anterior, es que se cerró: esa queda con aviso.
    await e.operador.post(url, { tipo: 'revisar' });
    const t3 = (await pc('POST', '/tomar', llave)).cuerpo.tarea;
    await pc('POST', '/tomar', llave);
    const f3 = await ctx.prisma.tareaRobot.findUniqueOrThrow({ where: { id: t3.id } });
    expect(f3.estado).toBe('error');
    expect(f3.mensaje).toContain('Se cerró NV Robot');

    // Quitada desde el panel, la llave deja de servir (la PC queda anotada, no se borra).
    const id = v.cuerpo.id as string;
    expect((await e.operador.delete(`/gestion-automatica/pcs/${id}`)).cuerpo).toEqual([]);
    expect((await pc('POST', '/tomar', llave)).estado).toBe(401);
    expect(await ctx.prisma.robotPc.count()).toBe(1);
    lista = (await e.operador.get('/gestion-automatica/disney')).cuerpo;
    expect(lista.pcs).toEqual([]);
    expect(
      await ctx.prisma.auditoria.count({
        where: { accion: { in: ['robot.pc_vinculada', 'robot.pc_quitada'] } },
      }),
    ).toBe(2);
  });
});
