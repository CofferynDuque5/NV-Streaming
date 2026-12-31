import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanalAviso, Prisma } from '@nv/db';
import { ConfigAutomatizacionesService } from '../../src/automatizaciones/configuracion.service.js';
import { EjecutorAutomatizacionesService } from '../../src/automatizaciones/ejecutor.service.js';
import { inicioDiaCaracas } from '../../src/automatizaciones/horario.js';
import { TrabajosService } from '../../src/automatizaciones/trabajos.service.js';
import { WhatsAppPropioService } from '../../src/avisos/whatsapp-propio.service.js';
import { WhatsAppQrService } from '../../src/soporte/whatsapp-qr.service.js';
import { conectar, type Contexto, crearContexto, limpiar, prepararCatalogo } from './ayudas.js';

let ctx: Contexto;
beforeAll(async () => {
  ctx = await crearContexto();
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await limpiar(ctx.prisma);
});

const HORA = 3600_000;
const CLAVE = 'Clave-Secreta-123';
const PIN = '4821';

/** Una hora de hoy en Venezuela. */
const alas = (hora: number, dias = 0) =>
  new Date(inicioDiaCaracas(new Date(), dias).getTime() + hora * HORA);

const AJUSTES = {
  activo: true,
  desdeMinuto: 540,
  hastaMinuto: 1410,
  pausaMinSegundos: 20,
  pausaMaxSegundos: 60,
  maxPorHora: 30,
  maxPorDia: 150,
};

/** Una vuelta del envío a esa hora; lo recién encolado lleva la hora real y se adelanta. */
async function procesar(ahora: Date) {
  await ctx.prisma.salidaWhatsApp.updateMany({
    where: { estado: 'pendiente', intentos: 0 },
    data: { programadaPara: alas(0) },
  });
  return ctx.app.get(WhatsAppPropioService).procesar(ahora);
}

/** El número vinculado, sin WhatsApp de verdad: anota lo que se le pide enviar. */
function telefonoVinculado() {
  const qr = ctx.app.get(WhatsAppQrService);
  vi.spyOn(qr, 'conectado', 'get').mockReturnValue(true);
  const enviados: { telefono: string; texto: string }[] = [];
  vi.spyOn(qr, 'enviarTexto').mockImplementation((telefono, texto) => {
    enviados.push({ telefono, texto });
    return Promise.resolve({ referencia: `wa-${enviados.length}` });
  });
  return enviados;
}

async function escenario() {
  const admin = await conectar(ctx, 'admin');
  const operador = await conectar(ctx, 'operador');
  const catalogo = await prepararCatalogo(admin.n);
  await ctx.app.get(ConfigAutomatizacionesService).asegurar();
  const cuenta = await operador.n.post('/cuentas', {
    servicioId: catalogo.servicioId,
    usuario: 'maria.cine@example.com',
    clave: CLAVE,
    perfiles: 4,
  });
  expect(cuenta.estado).toBe(201);
  const perfiles = (cuenta.cuerpo.listaPerfiles as { id: string }[]).map((p) => p.id);
  await operador.n.patch(`/cuentas/${cuenta.cuerpo.id}/perfiles/${perfiles[0]}`, { pin: PIN });
  return { admin, operador, cuentaId: cuenta.cuerpo.id as string, perfiles, ...catalogo };
}
type Escenario = Awaited<ReturnType<typeof escenario>>;

let n = 0;
async function clienteConServicio(
  e: Escenario,
  datos: Partial<Prisma.SuscripcionUncheckedCreateInput> & {
    perfilId?: string;
    permiso?: boolean;
    clienteId?: string;
  } = {},
) {
  n += 1;
  const { perfilId, permiso = true, clienteId, ...resto } = datos;
  const cliente = clienteId
    ? await ctx.prisma.cliente.findUniqueOrThrow({ where: { id: clienteId } })
    : await ctx.prisma.cliente.create({
        data: {
          nombre: `Persona ${n}`,
          correo: `wa${n}@correo.test`,
          contactos: {
            create: {
              tipo: 'whatsapp',
              valor: `0414-100${String(n).padStart(4, '0')}`,
              consentimientoEn: permiso ? new Date() : null,
            },
          },
        },
      });
  const s = await ctx.prisma.suscripcion.create({
    data: {
      clienteId: cliente.id,
      planId: e.planId,
      estado: 'activa',
      moneda: 'VES',
      inicioEn: alas(0, -30),
      venceEn: alas(12),
      ...resto,
    },
  });
  if (perfilId) {
    await ctx.prisma.perfilCuenta.update({
      where: { id: perfilId },
      data: { estado: 'asignado', suscripcionId: s.id, asignadoEn: new Date() },
    });
  }
  return { cliente, s };
}

const activar = (
  tipo: string,
  parametros?: Prisma.InputJsonObject,
  canales: CanalAviso[] = ['whatsapp'],
) =>
  ctx.prisma.automatizacion.update({
    where: { tipo },
    data: { activa: true, canales, ...(parametros ? { parametros } : {}) },
  });

const encender = (datos: Partial<typeof AJUSTES> = {}) =>
  ctx.prisma.ajustesWhatsApp.upsert({
    where: { id: 1 },
    create: { id: 1, ...AJUSTES, ...datos },
    update: { ...AJUSTES, ...datos },
  });

const ejecutar = async (tipo: 'vence_hoy' | 'corte_automatico', ahora: Date) =>
  (await ctx.app
    .get(EjecutorAutomatizacionesService)
    .ejecutar(tipo, { disparo: 'programada', ahora }))!;

const corte = (parametros: Prisma.InputJsonObject = {}) =>
  activar('corte_automatico', { hora: 22, diasAtras: 2, maxPorNoche: 50, ...parametros }, [
    'correo',
  ]);

const perfil = (id: string) => ctx.prisma.perfilCuenta.findUniqueOrThrow({ where: { id } });

describe('avisos por el número propio', () => {
  it('viene apagado, y solo administración lo enciende', async () => {
    const e = await escenario();
    const inicial = await e.operador.n.get('/avisos-whatsapp');
    expect(inicial.cuerpo.ajustes).toEqual({ ...AJUSTES, activo: false });
    const ventas = await conectar(ctx, 'ventas');
    const cliente = await conectar(ctx, 'cliente');
    expect((await cliente.n.get('/avisos-whatsapp')).estado).toBe(403);
    for (const quien of [e.operador, ventas, cliente]) {
      expect((await quien.n.pedir('PUT', '/avisos-whatsapp', AJUSTES)).estado).toBe(403);
      expect((await quien.n.post('/avisos-whatsapp/vaciar')).estado).toBe(403);
    }
    const r = await e.admin.n.pedir('PUT', '/avisos-whatsapp', {
      ...AJUSTES,
      avisos: ['vence_hoy'],
    });
    expect(r.estado).toBe(200);
    expect(r.cuerpo.ajustes.activo).toBe(true);
    const conWhatsApp = (r.cuerpo.avisos as { tipo: string; whatsapp: boolean }[]).filter(
      (a) => a.whatsapp,
    );
    expect(conWhatsApp.map((a) => a.tipo)).toEqual(['vence_hoy']);
    expect(
      await ctx.prisma.auditoria.count({ where: { accion: 'avisos_whatsapp.ajustados' } }),
    ).toBe(1);
    // Al revés no vale, ni sin pausa entre mensajes.
    for (const mal of [{ desdeMinuto: 1400, hastaMinuto: 600 }, { pausaMinSegundos: 0 }]) {
      expect(
        (await e.admin.n.pedir('PUT', '/avisos-whatsapp', { ...AJUSTES, ...mal })).estado,
      ).toBe(400);
    }
  });

  it('«vence hoy» junta los servicios de cada cliente, espera su turno y queda en la bandeja', async () => {
    const e = await escenario();
    const enviados = telefonoVinculado();
    await encender();
    await activar('vence_hoy');
    const uno = await clienteConServicio(e);
    await clienteConServicio(e, { clienteId: uno.cliente.id });
    await clienteConServicio(e, { permiso: false });
    await clienteConServicio(e, { venceEn: alas(12, 1) });

    const r = await ejecutar('vence_hoy', alas(9));
    expect(r.estado).toBe('completada');
    const salidas = await ctx.prisma.salidaWhatsApp.findMany();
    expect(salidas).toHaveLength(1);
    expect(salidas[0]!.cuerpoCifrado).not.toContain('NV Cine');

    // Fuera de horario no sale nada; dentro, de uno en uno.
    expect(await procesar(alas(8))).toBe('nada');
    expect(await procesar(alas(9.1))).toBe('enviado');
    expect(await procesar(alas(9.2))).toBe('nada');
    expect(enviados).toHaveLength(1);
    expect(enviados[0]!.texto).toContain('Hoy vencen estos servicios');
    const notificacion = await ctx.prisma.notificacion.findFirstOrThrow({
      where: { plantilla: 'venceHoy', canal: 'whatsapp', estado: 'enviada' },
    });
    expect(notificacion.referenciaExterna).toBe('wa-1');
    // A quien no dio permiso para WhatsApp le llegó por correo.
    expect(
      await ctx.prisma.notificacion.count({
        where: { plantilla: 'venceHoy', canal: 'correo', estado: 'enviada' },
      }),
    ).toBe(1);
    expect(await ctx.prisma.mensajeWhatsApp.count({ where: { waId: 'wa-1' } })).toBe(1);
    expect((await ctx.prisma.salidaWhatsApp.findFirstOrThrow()).cuerpoCifrado).toBeNull();

    // Repetir la vuelta no vuelve a escribirle; la segunda hora sí, como último aviso.
    await ejecutar('vence_hoy', alas(9.3));
    expect(await ctx.prisma.salidaWhatsApp.count()).toBe(1);
    await ejecutar('vence_hoy', alas(20));
    expect(await procesar(alas(20.1))).toBe('enviado');
    expect(enviados[1]!.texto).toContain('último aviso');
  });

  it('respeta el tope por hora y reintenta sin perder el mensaje si falla', async () => {
    const e = await escenario();
    telefonoVinculado();
    await encender({ maxPorHora: 1 });
    await activar('vence_hoy');
    await clienteConServicio(e);
    await clienteConServicio(e);
    await ejecutar('vence_hoy', alas(9));
    expect(await procesar(alas(9.1))).toBe('enviado');
    expect(await procesar(alas(9.5))).toBe('nada');
    vi.spyOn(ctx.app.get(WhatsAppQrService), 'enviarTexto').mockRejectedValue(new Error('sin red'));
    for (const h of [10.2, 10.4, 10.6]) {
      expect(await procesar(alas(h))).toBe('fallido');
    }
    expect(await procesar(alas(10.8))).toBe('nada');
    expect(await ctx.prisma.salidaWhatsApp.count({ where: { estado: 'fallida' } })).toBe(1);
  });

  it('al renovar se descarta el cobro que esperaba y se confirma la renovación', async () => {
    const e = await escenario();
    const enviados = telefonoVinculado();
    await encender();
    await activar('vence_hoy');
    await activar('renovacion_guardada');
    const { s } = await clienteConServicio(e);
    await ejecutar('vence_hoy', alas(9));
    const r = await e.admin.n.post(`/suscripciones/${s.id}/renovar-pagada`, {
      metodoCobroId: e.pagoMovilId,
      meses: 1,
    });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    await ctx.app.get(TrabajosService).procesarTodo();
    const [descartada] = await ctx.prisma.salidaWhatsApp.findMany({
      where: { plantilla: 'venceHoy' },
    });
    expect(descartada).toMatchObject({ estado: 'cancelada', cuerpoCifrado: null });
    expect(await procesar(alas(10))).toBe('enviado');
    expect(await procesar(alas(10.1))).toBe('nada');
    expect(enviados[0]!.texto).toContain('quedó guardada');
  });

  it('los datos nuevos llegan completos solo si se encendió, y la bandeja los guarda tapados', async () => {
    const e = await escenario();
    const enviados = telefonoVinculado();
    await encender();
    await activar('aviso_datos_acceso', { conDatos: true });
    await clienteConServicio(e, { perfilId: e.perfiles[0], venceEn: alas(12, 20) });
    const nueva = 'Otra-Clave-987';
    const r = await e.operador.n.patch(`/cuentas/${e.cuentaId}`, { clave: nueva });
    expect(r.estado).toBe(200);
    await ctx.app.get(TrabajosService).procesarTodo();
    expect(await procesar(alas(10))).toBe('enviado');
    expect(enviados[0]!.texto).toContain(nueva);
    const enBandeja = await ctx.prisma.mensajeWhatsApp.findFirstOrThrow({
      where: { waId: 'wa-1' },
    });
    expect(enBandeja.texto).not.toContain(nueva);
    expect(enBandeja.texto).not.toContain(PIN);
    const auditoria = JSON.stringify(await ctx.prisma.auditoria.findMany());
    expect(auditoria).not.toContain(nueva);
  });

  it('el freno de mano descarta lo que espera turno', async () => {
    const e = await escenario();
    telefonoVinculado();
    await encender();
    await activar('vence_hoy');
    await clienteConServicio(e);
    await ejecutar('vence_hoy', alas(9));
    const r = await e.admin.n.post('/avisos-whatsapp/vaciar');
    expect(r.estado).toBe(200);
    expect(r.cuerpo.cola.pendientes).toBe(0);
    expect(await procesar(alas(10))).toBe('nada');
  });
});

describe('corte automático', () => {
  it('a las 10 p. m. libera el perfil de quien venció hoy, y antes no', async () => {
    const e = await escenario();
    await corte();
    const { s } = await clienteConServicio(e, { perfilId: e.perfiles[0] });
    const alDia = await clienteConServicio(e, { perfilId: e.perfiles[1], venceEn: alas(12, 5) });
    const viejo = await clienteConServicio(e, { perfilId: e.perfiles[2], venceEn: alas(12, -10) });

    await ejecutar('corte_automatico', alas(21));
    expect((await perfil(e.perfiles[0]!)).estado).toBe('asignado');

    const r = await ejecutar('corte_automatico', alas(22));
    expect(r.resumen).toContain('1 perfil liberado');
    expect((await perfil(e.perfiles[0]!)).suscripcionId).toBeNull();
    expect((await perfil(e.perfiles[1]!)).suscripcionId).toBe(alDia.s.id);
    // Lo vencido hace mucho lo decide una persona.
    expect((await perfil(e.perfiles[2]!)).suscripcionId).toBe(viejo.s.id);
    const cortada = await ctx.prisma.suscripcion.findUniqueOrThrow({ where: { id: s.id } });
    expect(cortada.estado).toBe('suspendida');
    const auditoria = await ctx.prisma.auditoria.findFirstOrThrow({
      where: { accion: 'suscripcion.cortada', entidadId: s.id },
    });
    expect(auditoria.actorId).toBeNull();
    // El equipo recibe la lista de lo que falta cambiar a mano.
    expect(
      await ctx.prisma.correoSaliente.count({ where: { plantilla: 'corteAutomatico' } }),
    ).toBeGreaterThan(0);
  });

  it('no toca a quien tiene un pago en revisión o una nota «No cortar»', async () => {
    const e = await escenario();
    await corte();
    const conPago = await clienteConServicio(e, { perfilId: e.perfiles[0] });
    const conNota = await clienteConServicio(e, { perfilId: e.perfiles[1] });
    const metodo = await ctx.prisma.metodoCobro.findFirstOrThrow();
    const factura = await ctx.prisma.factura.create({
      data: {
        clienteId: conPago.cliente.id,
        suscripcionId: conPago.s.id,
        concepto: 'renovacion',
        moneda: 'VES',
        subtotal: '200',
        total: '200',
        tasa: '40',
        totalUsd: '5',
        venceEn: alas(23),
      },
    });
    await ctx.prisma.pago.create({
      data: {
        clienteId: conPago.cliente.id,
        facturaId: factura.id,
        metodoCobroId: metodo.id,
        referencia: 'NVP-PRUEBA1',
        moneda: 'VES',
        montoDeclarado: '200',
        fechaPago: new Date(),
      },
    });
    await ctx.prisma.notaInterna.create({
      data: {
        clienteId: conNota.cliente.id,
        autorId: e.operador.usuario.id,
        tipo: 'no_cortar',
        texto: 'Paga mañana',
      },
    });
    const r = await ejecutar('corte_automatico', alas(22));
    expect(r.resumen).toContain('2 sin tocar');
    expect((await perfil(e.perfiles[0]!)).estado).toBe('asignado');
    expect((await perfil(e.perfiles[1]!)).estado).toBe('asignado');
  });

  it('si hay más cortes que el tope no corta a nadie y avisa', async () => {
    const e = await escenario();
    await corte({ maxPorNoche: 1 });
    await clienteConServicio(e, { perfilId: e.perfiles[0] });
    await clienteConServicio(e, { perfilId: e.perfiles[1] });
    const r = await ejecutar('corte_automatico', alas(22));
    expect(r.resumen).toContain('Detenido');
    expect(await ctx.prisma.perfilCuenta.count({ where: { estado: 'asignado' } })).toBe(2);
    expect(
      await ctx.prisma.correoSaliente.count({ where: { plantilla: 'corteDetenido' } }),
    ).toBeGreaterThan(0);
  });

  it('el mismo cliente con otro perfil al día no lo pierde', async () => {
    const e = await escenario();
    await corte();
    const uno = await clienteConServicio(e, { perfilId: e.perfiles[0] });
    await clienteConServicio(e, {
      clienteId: uno.cliente.id,
      perfilId: e.perfiles[1],
      venceEn: alas(12, 9),
    });
    await ejecutar('corte_automatico', alas(22));
    expect((await perfil(e.perfiles[0]!)).estado).not.toBe('asignado');
    expect((await perfil(e.perfiles[1]!)).estado).toBe('asignado');
  });
});
