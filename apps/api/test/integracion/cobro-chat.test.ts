import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WhatsAppBandejaService } from '../../src/soporte/whatsapp-bandeja.service.js';
import { conectar, type Contexto, crearContexto, limpiar, prepararCatalogo } from './ayudas.js';

const TELEFONO = '584141234567';
const DIA = 24 * 3600_000;

let ctx: Contexto;
beforeAll(async () => {
  ctx = await crearContexto({ WHATSAPP_PROVEEDOR: 'sandbox' });
});
afterAll(async () => {
  await ctx.app.close();
});

let clienteId: string;
let suscripcionId: string;
let admin: Awaited<ReturnType<typeof conectar>>;
beforeEach(async () => {
  await limpiar(ctx.prisma);
  admin = await conectar(ctx, 'admin');
  const { planId } = await prepararCatalogo(admin.n);
  const cliente = await ctx.prisma.cliente.create({
    data: {
      nombre: 'Ana Pérez',
      correo: 'ana@example.com',
      contactos: { create: { tipo: 'whatsapp', valor: '+58 414-123-4567' } },
    },
  });
  clienteId = cliente.id;
  suscripcionId = (
    await ctx.prisma.suscripcion.create({
      data: {
        clienteId,
        planId,
        moneda: 'USD',
        estado: 'activa',
        inicioEn: new Date(Date.now() - 28 * DIA),
        venceEn: new Date(Date.now() + 2 * DIA),
      },
    })
  ).id;
  await encender();
});

async function encender(activa = true) {
  const r = await admin.n.patch('/automatizaciones/cobro_por_chat', { activa });
  expect(r.estado).toBe(200);
}

/** El cliente escribe y se devuelven las respuestas automáticas que recibió después. */
async function escribe(texto: string, telefono = TELEFONO, fecha = new Date()) {
  const antes = new Date();
  await ctx.app.get(WhatsAppBandejaService).entrante({
    telefono,
    waId: randomUUID(),
    tipo: 'text',
    texto,
    fecha,
    nombre: 'Ana',
  });
  const filas = await ctx.prisma.mensajeWhatsApp.findMany({
    where: { direccion: 'saliente', tipo: { startsWith: 'bot_' }, creadoEn: { gte: antes } },
    orderBy: { creadoEn: 'asc' },
  });
  return filas.map((f) => f.texto);
}

describe('Cobro por chat', () => {
  it('pregunta el método y después da el monto en la moneda de ese método', async () => {
    const [lista] = await escribe('Hola, quiero renovar, ¿cómo pago?');
    expect(lista).toContain('NV Cine · Mensual');
    expect(lista).toMatch(/\d\. Pago Móvil \(bolívares\)/);
    expect(lista).toMatch(/\d\. Zelle \(dólares\)/);
    // Hasta que elija no se le da un monto.
    expect(lista).not.toMatch(/5,00|200,00/);

    const numero = /(\d)\. Pago Móvil/.exec(lista!)![1]!;
    const [monto] = await escribe(numero);
    expect(monto).toMatch(/Monto: \*Bs.*200,00\*/);
    expect(monto).toContain('teléfono 0414-0000000');

    // Puede cambiar de idea y nombrar otro.
    const [zelle] = await escribe('mejor pago por Zelle');
    expect(zelle).toMatch(/Monto: \*\$.*5\.00\*/);
    expect(zelle).toContain('pagos@example.com');

    // Solo informa: ni facturas ni pagos, y el equipo lo sigue viendo sin leer.
    expect(await ctx.prisma.factura.count()).toBe(0);
    expect(await ctx.prisma.pago.count()).toBe(0);
    expect((await ctx.prisma.conversacionWhatsApp.findFirstOrThrow()).noLeidos).toBe(3);
  });

  it('si dice que paga en bolívares, el monto va en bolívares, también el precio acordado', async () => {
    await ctx.prisma.suscripcion.update({
      where: { id: suscripcionId },
      data: { precioUsd: '3.50' },
    });
    const [r] = await escribe('¿puedo pagar en bolívares?');
    expect(r).toMatch(/Monto: \*Bs.*140,00\*/);
    expect(r).not.toContain('$');
  });

  it('una factura ya emitida en bolívares conserva su total; en dólares se recalcula', async () => {
    const f = await admin.n.post(`/suscripciones/${suscripcionId}/renovar`, { moneda: 'VES' });
    expect(f.estado).toBeLessThan(300);
    await admin.n.post('/finanzas/tasas', { moneda: 'VES', valor: '50' });
    expect((await escribe('pago en bs'))[0]).toMatch(/Bs.*200,00/);
    expect((await escribe('y por zelle?'))[0]).toMatch(/\$.*5\.00/);
  });

  it('no contesta apagada, a quien ya pagó, a desconocidos ni a lo que llegó tarde', async () => {
    expect(await escribe('ya pagué por pago móvil')).toEqual([]);
    expect(await escribe('no me entra Netflix')).toEqual([]);
    expect(await escribe('quiero pagar', '584240000000')).toEqual([]);
    expect(await escribe('quiero pagar', TELEFONO, new Date(Date.now() - DIA))).toEqual([]);
    await encender(false);
    expect(await escribe('quiero pagar')).toEqual([]);
  });

  it('no se mete si alguien del equipo está respondiendo, pero sí tras un aviso automático', async () => {
    await escribe('hola');
    const c = await ctx.prisma.conversacionWhatsApp.findFirstOrThrow();
    const r = await admin.n.post(`/whatsapp/conversaciones/${c.id}/mensajes`, {
      texto: 'Hola Ana, dime.',
    });
    expect(r.estado).toBe(201);
    expect(await escribe('quiero pagar')).toEqual([]);
    // Pasada la pausa, vuelve a contestar.
    await ctx.prisma.mensajeWhatsApp.updateMany({
      where: { direccion: 'saliente' },
      data: { creadoEn: new Date(Date.now() - 3600_000) },
    });
    expect(await escribe('quiero pagar')).toHaveLength(1);
  });

  it('el servicio de un revendedor no lo cobra NV, y un pago en revisión no se cobra otra vez', async () => {
    const rev = await conectar(ctx, 'revendedor');
    const r = await ctx.prisma.revendedor.create({
      data: {
        usuarioId: rev.usuario.id,
        nombreComercial: 'Reventas',
        estado: 'aprobado',
        telefono: '+58 424 555 6677',
      },
    });
    await ctx.prisma.suscripcion.update({
      where: { id: suscripcionId },
      data: { revendedorId: r.id },
    });
    expect(await escribe('quiero pagar')).toEqual([]);

    // El revendedor pregunta por su crédito desde su número: su deuda, en bolívares.
    await ctx.prisma.creditoRevendedor.create({
      data: {
        revendedorId: r.id,
        limiteUsd: '50',
        usadoUsd: '20',
        dias: 15,
        horaCorte: 22,
        alcance: 'credito',
        terminosVersion: '1.0',
        aceptadoPorId: rev.usuario.id,
        venceEn: new Date(Date.now() + 5 * DIA),
      },
    });
    const [deuda] = await escribe('voy a pagar en bolívares', '584245556677');
    expect(deuda).toMatch(/Bs.*800,00/);
    expect(deuda).toContain('línea de crédito');
  });

  it('deja de contestar tras varias respuestas el mismo día', async () => {
    for (let i = 0; i < 8; i++) expect(await escribe('quiero pagar')).toHaveLength(1);
    expect(await escribe('quiero pagar')).toEqual([]);
  });
});
