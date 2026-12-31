import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NovedadTelegram } from '../../src/avisos/telegram-api.js';
import { NotificacionesService } from '../../src/avisos/notificaciones.service.js';
import { TelegramChatService } from '../../src/soporte/telegram-chat.service.js';
import { conectar, type Contexto, crearContexto, limpiar, prepararCatalogo } from './ayudas.js';

const TOKEN = '123456789:AAEhBP0av28abcdefghijklmnopqrstuvwx';
const DIA = 24 * 3600_000;
const ANA = 5_000_000_001;

interface Peticion {
  metodo: string;
  cuerpo: Record<string, unknown>;
}

let ctx: Contexto;
let peticiones: Peticion[];
/** Respuesta forzada para un método (por defecto, todo sale bien). */
let respuestas: Record<string, () => object>;
let admin: Awaited<ReturnType<typeof conectar>>;

beforeAll(async () => {
  ctx = await crearContexto();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await ctx.app.close();
});

let numero = 100;
beforeEach(async () => {
  vi.restoreAllMocks();
  await limpiar(ctx.prisma);
  peticiones = [];
  respuestas = {};
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opciones) => {
    const dir = String(url);
    if (dir.includes('/file/bot')) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]));
    const metodo = dir.slice(dir.lastIndexOf('/') + 1);
    const cuerpo =
      typeof opciones?.body === 'string'
        ? (JSON.parse(opciones.body) as Record<string, unknown>)
        : {};
    peticiones.push({ metodo, cuerpo });
    const forzada = respuestas[metodo]?.();
    if (forzada) return Response.json(forzada);
    const result =
      metodo === 'getMe'
        ? { id: 1, is_bot: true, first_name: 'NV Avisos', username: 'nv_avisos_bot' }
        : metodo.startsWith('send')
          ? { message_id: (numero += 1) }
          : metodo === 'getFile'
            ? { file_path: 'photos/a.jpg', file_size: 4 }
            : true;
    return Response.json({ ok: true, result });
  });
  admin = await conectar(ctx, 'admin');
});

const textos = () =>
  peticiones.filter((p) => p.metodo === 'sendMessage').map((p) => String(p.cuerpo['text']));

const conectarBot = () => admin.n.post('/telegram/conexion', { token: TOKEN });

const encender = async (avisos: string[] = []) => {
  const r = await admin.n.put('/telegram', { activo: true, avisos });
  expect(r.estado).toBe(200);
};

let novedad = 0;
const recibir = (n: Omit<NovedadTelegram, 'update_id'>) =>
  ctx.app.get(TelegramChatService).recibir({ update_id: (novedad += 1), ...n });

const mensaje = (resto: object, de = ANA) =>
  recibir({
    message: {
      message_id: (numero += 1),
      date: Math.floor(Date.now() / 1000),
      chat: { id: de, type: 'private' },
      from: { id: de, first_name: 'Ana', username: 'ana_p' },
      ...resto,
    },
  });

const cliente = (nombre: string, telefono?: string) =>
  ctx.prisma.cliente.create({
    data: {
      nombre,
      correo: `${nombre.toLowerCase().replace(/\W/g, '')}@correo.test`,
      ...(telefono ? { contactos: { create: { tipo: 'whatsapp', valor: telefono } } } : {}),
    },
  });

async function vincular(clienteId: string, chat = ANA) {
  const r = await admin.n.post<{ url: string }>(`/clientes/${clienteId}/telegram/enlace`);
  expect(r.estado).toBe(201);
  await mensaje({ text: `/start ${r.cuerpo.url.split('start=')[1]}` }, chat);
  return r.cuerpo.url;
}

const avisar = (clienteId: string, clave: string, canales?: ('telegram' | 'correo')[]) =>
  ctx.app.get(NotificacionesService).avisar({
    plantilla: 'avisoGracia',
    destinatario: { clienteId },
    claveUnica: clave,
    automatizacion: 'aviso_gracia',
    canales: canales ?? ['telegram'],
    contenido: (nombre) => ({
      correo: { asunto: 'A', html: '<p>A</p>', texto: `Hola ${nombre}` },
      mensaje: `${nombre}, tu clave es Secreta*1*`,
      mensajeBandeja: `${nombre}, tu clave es ••••••`,
    }),
  });

describe('Bot de Telegram', () => {
  it('se conecta con el token, que queda cifrado y no se devuelve ni se audita', async () => {
    const r = await conectarBot();
    expect(r.estado).toBe(200);
    expect(r.cuerpo).toMatchObject({
      bot: { usuario: 'nv_avisos_bot', enlace: 'https://t.me/nv_avisos_bot' },
      activo: false,
    });
    expect(peticiones.map((p) => p.metodo)).toEqual(['getMe', 'deleteWebhook', 'setMyCommands']);
    const fila = await ctx.prisma.ajustesTelegram.findUniqueOrThrow({ where: { id: 1 } });
    expect(fila.tokenCifrado).toMatch(/^v1\./);
    const auditoria = await ctx.prisma.auditoria.findMany();
    expect(
      JSON.stringify([r.cuerpo, auditoria, fila], (_, v) =>
        typeof v === 'bigint' ? String(v) : v,
      ),
    ).not.toContain(TOKEN);
    expect(auditoria.some((a) => a.accion === 'telegram.conectado')).toBe(true);
  });

  it('un token que Telegram rechaza no se guarda, y el error no lo muestra', async () => {
    respuestas['getMe'] = () => ({ ok: false, error_code: 401, description: 'Unauthorized' });
    const r = await conectarBot();
    expect(r.estado).toBe(422);
    expect(r.cuerpo.error.codigo).toBe('TOKEN_INVALIDO');
    vi.mocked(globalThis.fetch).mockRejectedValue(new Error(`falló https://x/bot${TOKEN}/getMe`));
    const caido = await conectarBot();
    expect(caido.estado).toBe(502);
    expect(JSON.stringify([r.cuerpo, caido.cuerpo])).not.toContain(TOKEN);
    expect(await ctx.prisma.ajustesTelegram.count()).toBe(0);
  });

  it('solo quien configura automatizaciones lo conecta, lo cambia o lo quita', async () => {
    await conectarBot();
    for (const rol of ['ventas', 'operador', 'cliente', 'revendedor'] as const) {
      const { n } = await conectar(ctx, rol);
      expect((await n.post('/telegram/conexion', { token: TOKEN })).estado).toBe(403);
      expect((await n.put('/telegram', { activo: true, avisos: [] })).estado).toBe(403);
      expect((await n.pedir('DELETE', '/telegram/conexion')).estado).toBe(403);
    }
    expect((await admin.n.pedir('DELETE', '/telegram/conexion')).cuerpo.bot).toBeNull();
    expect((await admin.n.put('/telegram', { activo: true, avisos: [] })).estado).toBe(409);
  });

  it('al encenderlo se elige qué avisos salen, sin dejar ninguno mudo', async () => {
    await conectarBot();
    await encender(['vence_hoy', 'aviso_gracia']);
    const canales = async (tipo: string) =>
      (await ctx.prisma.automatizacion.findUniqueOrThrow({ where: { tipo } })).canales;
    expect(await canales('aviso_gracia')).toEqual(['correo', 'telegram']);
    expect(await canales('cobro_por_chat')).not.toContain('telegram');
    await ctx.prisma.automatizacion.update({
      where: { tipo: 'aviso_gracia' },
      data: { canales: ['telegram'] },
    });
    await encender([]);
    expect(await canales('aviso_gracia')).toEqual(['correo']);
  });
});

describe('Vincular el Telegram', () => {
  beforeEach(async () => {
    await conectarBot();
  });

  it('el enlace vincula una sola vez y vence', async () => {
    const ana = await cliente('Ana Pérez');
    const url = await vincular(ana.id);
    expect(url).toMatch(/^https:\/\/t\.me\/nv_avisos_bot\?start=[\w-]{43}$/);
    expect(textos().at(-1)).toContain('Listo, Ana Pérez');
    const v = await admin.n.get(`/clientes/${ana.id}/telegram`);
    expect(v.cuerpo).toMatchObject({ disponible: true, vinculo: { usuario: 'ana_p' } });

    // Otra persona con el mismo enlace no se queda con la cuenta.
    await mensaje({ text: `/start ${url.split('start=')[1]}` }, 777);
    expect(textos().at(-1)).toContain('ya se usó o venció');
    const otro = await admin.n.post(`/clientes/${ana.id}/telegram/enlace`);
    await ctx.prisma.enlaceTelegram.updateMany({ data: { caducaEn: new Date(Date.now() - 1) } });
    await mensaje({ text: `/start ${otro.cuerpo.url.split('start=')[1]}` }, 777);
    const vinculo = await ctx.prisma.vinculoTelegram.findUniqueOrThrow({
      where: { clienteId: ana.id },
    });
    expect(vinculo.chatId).toBe(BigInt(ANA));
  });

  it('cada quien vincula y quita solo el suyo', async () => {
    const c = await conectar(ctx, 'cliente');
    expect((await c.n.get('/autoservicio/telegram')).cuerpo.vinculo).toBeNull();
    const r = await c.n.post('/autoservicio/telegram/enlace');
    await mensaje({ text: `/start ${r.cuerpo.url.split('start=')[1]}` });
    expect((await c.n.get('/autoservicio/telegram')).cuerpo.vinculo.usuario).toBe('ana_p');

    const ana = await cliente('Ana Pérez');
    expect((await c.n.post(`/clientes/${ana.id}/telegram/enlace`)).estado).toBe(403);
    expect((await c.n.get('/revendedor/telegram')).estado).toBe(403);
    expect((await c.n.pedir('DELETE', '/autoservicio/telegram')).cuerpo.vinculo).toBeNull();
    // Sin ficha aprobada no hay Telegram de revendedor.
    const rev = await conectar(ctx, 'revendedor');
    expect((await rev.n.post('/revendedor/telegram/enlace')).estado).toBe(403);
  });

  it('comparte su propio número y se reconoce, aunque esté anotado sin código de país', async () => {
    const ana = await cliente('Ana Pérez', '0414-123-4567');
    await mensaje({ text: '/start' });
    expect(peticiones.at(-1)!.cuerpo).toHaveProperty('reply_markup.keyboard');
    // Un contacto reenviado no es prueba de nada.
    await mensaje({ contact: { phone_number: '+584141234567', user_id: 999 } });
    expect(textos().at(-1)).toContain('no es el tuyo');
    expect(await ctx.prisma.vinculoTelegram.count({ where: { clienteId: ana.id } })).toBe(0);
    await mensaje({ contact: { phone_number: '584141234567', user_id: ANA } });
    expect(textos().at(-1)).toContain('Listo, Ana Pérez');

    // Si el número está en dos fichas, lo decide una persona.
    await cliente('Otra Ana', '+58 414 1234567');
    await mensaje({ contact: { phone_number: '584141234567', user_id: 888 } }, 888);
    expect(textos().at(-1)).toContain('más de una cuenta');
  });

  it('/salir quita el permiso y anula los enlaces pendientes', async () => {
    const ana = await cliente('Ana Pérez');
    await vincular(ana.id);
    await admin.n.post(`/clientes/${ana.id}/telegram/enlace`);
    await mensaje({ text: '/salir' });
    expect(textos().at(-1)).toContain('ya no te mando avisos');
    expect(await ctx.prisma.enlaceTelegram.count()).toBe(0);
    expect((await admin.n.get(`/clientes/${ana.id}/telegram`)).cuerpo.vinculo).toBeNull();
  });
});

describe('Avisos por Telegram', () => {
  it('salen al Telegram vinculado y la bandeja guarda la versión sin claves', async () => {
    await conectarBot();
    const ana = await cliente('Ana');
    await vincular(ana.id);
    await encender();
    expect(await avisar(ana.id, 'a1')).toMatchObject({ enviadas: 1, fallidas: 0 });
    // La clave llega exacta: los asteriscos no se toman por negrita.
    expect(textos().at(-1)).toBe('Ana, tu clave es Secreta*1*');
    const guardado = await ctx.prisma.mensajeWhatsApp.findFirstOrThrow({
      include: { conversacion: true },
    });
    expect(guardado.texto).toBe('Ana, tu clave es ••••••');
    expect(guardado.conversacion).toMatchObject({ canal: 'telegram', clienteId: ana.id });
    expect(await avisar(ana.id, 'a1')).toMatchObject({ enviadas: 0, repetidas: 1 });
    const lista = await admin.n.get('/notificaciones?canal=telegram');
    expect(lista.cuerpo.elementos[0]).toMatchObject({
      destino: 'Telegram ***0001',
      estado: 'enviada',
    });
  });

  it('sin vincular, apagado o bloqueado, el aviso llega por correo', async () => {
    await conectarBot();
    const ana = await cliente('Ana');
    const enviado = async (clave: string) =>
      (
        await ctx.prisma.notificacion.findMany({
          where: { claveUnica: { startsWith: `${clave}:` } },
          orderBy: { canal: 'asc' },
        })
      ).map((x) => `${x.canal}:${x.estado}`);
    await encender();
    await avisar(ana.id, 'b1');
    expect(await enviado('b1')).toEqual(['correo:enviada', 'telegram:omitida']);

    await vincular(ana.id);
    await admin.n.put('/telegram', { activo: false, avisos: [] });
    await avisar(ana.id, 'b2');
    expect(await enviado('b2')).toEqual(['correo:enviada', 'telegram:omitida']);

    await encender();
    respuestas['sendMessage'] = () => ({
      ok: false,
      error_code: 403,
      description: 'Forbidden: bot was blocked by the user',
    });
    await avisar(ana.id, 'b3');
    expect(await enviado('b3')).toEqual(['correo:enviada', 'telegram:fallida']);
    expect((await admin.n.get(`/clientes/${ana.id}/telegram`)).cuerpo.vinculo.bloqueado).toBe(true);
    const antes = peticiones.length;
    await avisar(ana.id, 'b4');
    expect(peticiones.length).toBe(antes);
  });

  it('si Telegram pide esperar, espera y lo manda una sola vez', async () => {
    await conectarBot();
    const ana = await cliente('Ana');
    await vincular(ana.id);
    await encender();
    let veces = 0;
    respuestas['sendMessage'] = () =>
      (veces += 1) === 1
        ? { ok: false, error_code: 429, description: 'x', parameters: { retry_after: 0 } }
        : { ok: true, result: { message_id: 9001 } };
    expect(await avisar(ana.id, 'c1')).toMatchObject({ enviadas: 1 });
    expect(veces).toBe(2);
  });

  it('la prueba llega a quien ya le habló al bot', async () => {
    await conectarBot();
    const probar = () =>
      admin.n.post('/notificaciones/prueba', { canal: 'telegram', destino: '@Ana_P' });
    expect((await probar()).estado).toBe(400);
    await mensaje({ text: '/start' });
    expect((await probar()).estado).toBe(200);
    expect(textos().at(-1)).toContain('Telegram');
  });
});

describe('Bandeja con Telegram', () => {
  it('recibe, responde, reacciona, borra y abre fotos', async () => {
    await conectarBot();
    const ana = await cliente('Ana');
    await vincular(ana.id);
    await mensaje({ text: 'No me entra', message_id: 41 });
    await mensaje({ caption: 'mi pago', photo: [{ file_id: 'chica' }, { file_id: 'grande' }] });
    // El mismo mensaje repetido por Telegram no se duplica.
    await mensaje({ text: 'No me entra', message_id: 41 });
    const { cuerpo: bandeja } = await admin.n.get('/whatsapp/conversaciones');
    expect(bandeja.telegram).toBe(true);
    expect(bandeja.conversaciones).toHaveLength(1);
    expect(bandeja.conversaciones[0]).toMatchObject({
      canal: 'telegram',
      telefono: 'Telegram',
      cliente: { nombre: 'Ana' },
      noLeidos: 2,
    });
    const { id } = bandeja.conversaciones[0];
    const { cuerpo: chat } = await admin.n.get(`/whatsapp/conversaciones/${id}`);
    const [texto, foto] = chat.mensajes;
    expect(foto.medio).toMatchObject({ tipo: 'imagen', disponible: true });
    expect(
      (
        await ctx.app.inject({
          url: `/api/v1/whatsapp/mensajes/${foto.id}/medio`,
          headers: { cookie: admin.n.cookie! },
        })
      ).headers['content-type'],
    ).toBe('image/jpeg');
    expect(peticiones.at(-1)).toMatchObject({ metodo: 'getFile', cuerpo: { file_id: 'grande' } });

    const r = await admin.n.post(`/whatsapp/conversaciones/${id}/mensajes`, {
      texto: 'Ya lo reviso',
      respuestaDe: texto.id,
    });
    expect(r.estado).toBe(201);
    expect(peticiones.at(-1)!.cuerpo).toMatchObject({
      chat_id: String(ANA),
      reply_parameters: { message_id: 41 },
    });
    await admin.n.put(`/whatsapp/mensajes/${texto.id}/reaccion`, { emoji: '❤️' });
    expect(peticiones.at(-1)!.cuerpo['reaction']).toEqual([{ type: 'emoji', emoji: '❤' }]);
    const borrado = await admin.n.pedir('DELETE', `/whatsapp/mensajes/${r.cuerpo.id}`);
    expect(borrado.estado).toBe(200);
    expect(peticiones.at(-1)!.metodo).toBe('deleteMessage');
  });

  it('a quien no conoce le pide el número una sola vez, y no escucha grupos', async () => {
    await conectarBot();
    await mensaje({ text: 'hola' });
    await mensaje({ text: 'quiero netflix' });
    expect(textos().filter((t) => t.includes('Compartir mi número'))).toHaveLength(1);
    await recibir({
      message: {
        message_id: 1,
        date: 1,
        chat: { id: -5, type: 'group' },
        from: { id: 5 },
        text: 'x',
      },
    });
    expect(await ctx.prisma.conversacionWhatsApp.count()).toBe(1);
  });
});

describe('Cobro por chat en Telegram', () => {
  async function preparar() {
    await conectarBot();
    const { planId } = await prepararCatalogo(admin.n);
    const ana = await cliente('Ana');
    await ctx.prisma.suscripcion.create({
      data: {
        clienteId: ana.id,
        planId,
        moneda: 'USD',
        estado: 'activa',
        inicioEn: new Date(Date.now() - 28 * DIA),
        venceEn: new Date(Date.now() + 2 * DIA),
      },
    });
    await admin.n.patch('/automatizaciones/cobro_por_chat', { activa: true });
    return ana;
  }

  it('pregunta el método y da el monto; en bolívares si paga en bolívares', async () => {
    const ana = await preparar();
    await vincular(ana.id);
    await encender(['cobro_por_chat']);
    await avisar(ana.id, 'd1');
    await mensaje({ text: '¿cómo pago?' });
    const lista = textos().at(-1)!;
    expect(lista).toMatch(/\d\. Pago Móvil \(bolívares\)/);
    await mensaje({ text: /(\d)\. Pago Móvil/.exec(lista)![1] });
    expect(textos().at(-1)).toMatch(/^Pago Móvil\nMonto: Bs.*200,00\n/);
    expect(peticiones.at(-1)!.cuerpo['entities']).toHaveLength(2);
  });

  it('no contesta a quien no está vinculado ni si Telegram no está entre sus canales', async () => {
    const ana = await preparar();
    await mensaje({ text: 'quiero pagar' });
    expect(textos().join()).not.toContain('por pagar');
    await vincular(ana.id);
    await encender([]);
    await mensaje({ text: 'quiero pagar' });
    expect(textos().join()).not.toContain('por pagar');
  });
});
