import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CONTRASENA,
  conectar,
  type Contexto,
  crearContexto,
  limpiar,
  prepararCatalogo,
  tokenDelUltimoCorreo,
} from './ayudas.js';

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

const whatsapp = (c: {
  contactos: { tipo: string; valor: string; consentimientoEn: string | null }[];
}) => c.contactos.find((x) => x.tipo === 'whatsapp') ?? null;

describe('fichas de clientes', () => {
  it('al editar, un campo vacío borra el dato y uno sin enviar no cambia', async () => {
    const { n: admin } = await conectar(ctx, 'admin');
    const alta = await admin.post('/clientes', {
      nombre: 'Ana Pérez',
      correo: 'ana@example.com',
      documento: 'V-12345678',
      pais: 'VE',
      monedaPreferida: 'VES',
      whatsapp: '+58 412 0000000',
      aceptaWhatsapp: true,
    });
    expect(alta.estado).toBe(201);
    const id = alta.cuerpo.id as string;
    const consentido = whatsapp(alta.cuerpo)!.consentimientoEn;
    expect(consentido).not.toBeNull();

    // Cambiar solo el país no toca el WhatsApp ni la fecha del consentimiento.
    const pais = await admin.patch(`/clientes/${id}`, { pais: 'CO' });
    expect(pais.cuerpo.pais).toBe('CO');
    expect(pais.cuerpo.documento).toBe('V-12345678');
    expect(whatsapp(pais.cuerpo)!.consentimientoEn).toBe(consentido);

    // Retirar el consentimiento sin reenviar el número.
    const sinPermiso = await admin.patch(`/clientes/${id}`, { aceptaWhatsapp: false });
    expect(whatsapp(sinPermiso.cuerpo)).toMatchObject({
      valor: '+584120000000',
      consentimientoEn: null,
    });

    const vacio = await admin.patch(`/clientes/${id}`, { documento: '', correo: '', whatsapp: '' });
    expect(vacio.estado).toBe(200);
    expect(vacio.cuerpo).toMatchObject({ documento: null, correo: null, pais: 'CO' });
    expect(whatsapp(vacio.cuerpo)).toBeNull();
  });

  it('a un cliente que se registró solo le trae las cuentas de su ficha anterior', async () => {
    const { n: admin } = await conectar(ctx, 'admin');
    const e = await prepararCatalogo(admin);
    // Ficha que el equipo ya tenía, sin correo ni acceso, con una cuenta.
    const vieja = await admin.post('/clientes', {
      nombre: 'Rosa Gómez',
      whatsapp: '+58 414 1112233',
      responsable: 'Cliente',
    });
    expect(vieja.estado, JSON.stringify(vieja.cuerpo)).toBe(201);
    const viejaId = vieja.cuerpo.id as string;
    expect(
      (await admin.post('/suscripciones', { clienteId: viejaId, planId: e.planId, moneda: 'USD' }))
        .estado,
    ).toBe(201);
    // Se registra sola con su correo: queda en una ficha nueva, vacía.
    const { usuario, n: rosa } = await conectar(ctx, 'cliente', 'rosa@example.com');
    const nueva = await ctx.prisma.cliente.create({
      data: {
        usuarioId: usuario.id,
        nombre: 'Rosa G',
        correo: usuario.correo,
        origen: 'registro_web',
        contactos: { create: [{ tipo: 'telegram', valor: '@rosag' }] },
      },
    });

    // Se busca por los dígitos del WhatsApp o por el nombre; no sale su propia ficha.
    const porNumero = await admin.get(`/clientes/${nueva.id}/fichas-sin-acceso?q=4141112233`);
    expect(porNumero.cuerpo.map((f: { id: string }) => f.id)).toEqual([viejaId]);
    expect(porNumero.cuerpo[0]).toMatchObject({ suscripciones: 1, servicios: ['NV Cine'] });
    const porNombre = await admin.get(`/clientes/${nueva.id}/fichas-sin-acceso?q=rosa`);
    expect(porNombre.cuerpo.map((f: { id: string }) => f.id)).toEqual([viejaId]);

    const r = await admin.post(`/clientes/${nueva.id}/traer-cuentas`, { origenId: viejaId });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    expect(r.cuerpo).toEqual({ clienteId: viejaId, suscripciones: 1 });

    const ficha = await ctx.prisma.cliente.findUniqueOrThrow({
      where: { id: viejaId },
      include: { contactos: true },
    });
    expect(ficha).toMatchObject({
      usuarioId: usuario.id,
      correo: 'rosa@example.com',
      nombre: 'Rosa Gómez',
    });
    expect(ficha.contactos.map((c) => c.tipo).sort()).toEqual(['telegram', 'whatsapp']);
    expect(await ctx.prisma.cliente.findUniqueOrThrow({ where: { id: nueva.id } })).toMatchObject({
      usuarioId: null,
      estado: 'archivado',
    });
    // Ahora ve su cuenta en su panel.
    const panel = await rosa.get('/mi/suscripciones');
    expect(panel.estado).toBe(200);
    expect(JSON.stringify(panel.cuerpo)).toContain('NV Cine');

    // Otra vez no se puede: la ficha vieja ya tiene acceso.
    const otra = await admin.post(`/clientes/${viejaId}/traer-cuentas`, { origenId: nueva.id });
    expect(otra.estado).toBe(409);
  });

  it('une a su ficha la cuenta que quedó en otra ficha suya', async () => {
    const { n: admin } = await conectar(ctx, 'admin');
    const e = await prepararCatalogo(admin);
    const crearFicha = async (nombre: string, whatsapp: string) => {
      const r = await admin.post('/clientes', { nombre, whatsapp, responsable: 'Cliente' });
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      const id = r.cuerpo.id as string;
      const s = await admin.post('/suscripciones', {
        clienteId: id,
        planId: e.planId,
        moneda: 'USD',
      });
      expect(s.estado).toBe(201);
      return id;
    };
    const una = await crearFicha('Pedro Ruiz', '+58 414 5550001');
    const otra = await crearFicha('Pedro R', '+58 424 5550002');
    const { usuario, n: pedro } = await conectar(ctx, 'cliente', 'pedro@example.com');
    await ctx.prisma.cliente.update({ where: { id: una }, data: { usuarioId: usuario.id } });

    const r = await admin.post(`/clientes/${una}/unir-ficha`, { origenId: otra });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    expect(r.cuerpo).toEqual({ clienteId: una, suscripciones: 2 });
    expect(await ctx.prisma.suscripcion.count({ where: { clienteId: una } })).toBe(2);
    expect(await ctx.prisma.factura.count({ where: { clienteId: otra } })).toBe(0);
    const ficha = await ctx.prisma.cliente.findUniqueOrThrow({
      where: { id: una },
      include: { contactos: true },
    });
    expect(ficha.contactos.map((c) => c.valor).sort()).toEqual(['+584145550001', '+584245550002']);
    expect(ficha.revendedorId).toBeNull();
    expect(await ctx.prisma.cliente.findUniqueOrThrow({ where: { id: otra } })).toMatchObject({
      estado: 'archivado',
      usuarioId: null,
    });
    const panel = await pedro.get('/mi/suscripciones');
    expect(panel.estado).toBe(200);

    // Una ficha con su propio acceso no se puede unir.
    const ajena = await admin.post(`/clientes/${otra}/unir-ficha`, { origenId: una });
    expect(ajena.estado).toBe(409);
  });

  it('desasigna a un cliente traído por error: vuelve a su ficha del registro', async () => {
    const { n: admin } = await conectar(ctx, 'admin');
    const vieja = await admin.post('/clientes', { nombre: 'Marta Díaz' });
    const viejaId = vieja.cuerpo.id as string;
    const { usuario } = await conectar(ctx, 'cliente', 'marta@example.com');
    const nueva = await ctx.prisma.cliente.create({
      data: {
        usuarioId: usuario.id,
        nombre: 'Marta',
        correo: usuario.correo,
        origen: 'registro_web',
      },
    });
    expect(
      (await admin.post(`/clientes/${nueva.id}/traer-cuentas`, { origenId: viejaId })).estado,
    ).toBe(200);

    const r = await admin.post(`/clientes/${viejaId}/quitar-acceso`);
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    expect(r.cuerpo.clienteId).toBe(nueva.id);
    expect(
      (await ctx.prisma.cliente.findUniqueOrThrow({ where: { id: viejaId } })).usuarioId,
    ).toBeNull();
    expect(await ctx.prisma.cliente.findUniqueOrThrow({ where: { id: nueva.id } })).toMatchObject({
      usuarioId: usuario.id,
      estado: 'activo',
    });
    // Sin acceso ya no hay nada que desasignar.
    expect((await admin.post(`/clientes/${viejaId}/quitar-acceso`)).estado).toBe(409);
  });

  it('el equipo cambia el correo con el que entra un cliente; ventas no', async () => {
    const { n: admin } = await conectar(ctx, 'admin');
    const { usuario } = await conectar(ctx, 'cliente', 'leo@example.com');
    const ficha = await ctx.prisma.cliente.create({
      data: {
        usuarioId: usuario.id,
        nombre: 'Leo',
        correo: usuario.correo,
        origen: 'registro_web',
      },
    });
    const r = await admin.patch(`/clientes/${ficha.id}`, { correo: 'leo.nuevo@example.com' });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    expect(r.cuerpo.correo).toBe('leo.nuevo@example.com');
    expect((await ctx.prisma.usuario.findUniqueOrThrow({ where: { id: usuario.id } })).correo).toBe(
      'leo.nuevo@example.com',
    );
    const vacio = await admin.patch(`/clientes/${ficha.id}`, { correo: '' });
    expect(vacio.estado).toBe(409);
  });

  it('cada persona cambia su correo de acceso con un enlace al correo nuevo', async () => {
    const { usuario, n } = await conectar(ctx, 'revendedor', 'tienda@example.com');
    const mal = await n.post('/cuenta/correo', { correo: 'otra@example.com', contrasena: 'no-es' });
    expect(mal.estado).toBe(400);
    const r = await n.post('/cuenta/correo', {
      correo: 'Otra@Example.com',
      contrasena: CONTRASENA,
    });
    expect(r.estado, JSON.stringify(r.cuerpo)).toBe(200);
    // Hasta confirmar sigue el correo actual.
    expect((await ctx.prisma.usuario.findUniqueOrThrow({ where: { id: usuario.id } })).correo).toBe(
      'tienda@example.com',
    );
    const token = await tokenDelUltimoCorreo(ctx.prisma, 'otra@example.com');
    const ok = await n.post('/auth/correo/confirmar-cambio', { token });
    expect(ok.estado, JSON.stringify(ok.cuerpo)).toBe(200);
    expect(await ctx.prisma.usuario.findUniqueOrThrow({ where: { id: usuario.id } })).toMatchObject(
      {
        correo: 'otra@example.com',
        correoNuevo: null,
      },
    );
    expect((await n.post('/auth/correo/confirmar-cambio', { token })).estado).toBe(400);
  });

  it('no une si la ficha del registro ya tiene compras propias', async () => {
    const { n: admin } = await conectar(ctx, 'admin');
    const e = await prepararCatalogo(admin);
    const vieja = await admin.post('/clientes', { nombre: 'Luis Mora' });
    const { usuario } = await conectar(ctx, 'cliente', 'luis@example.com');
    const nueva = await ctx.prisma.cliente.create({
      data: {
        usuarioId: usuario.id,
        nombre: 'Luis',
        correo: usuario.correo,
        origen: 'registro_web',
      },
    });
    await admin.post('/suscripciones', { clienteId: nueva.id, planId: e.planId, moneda: 'USD' });
    const r = await admin.post(`/clientes/${nueva.id}/traer-cuentas`, {
      origenId: vieja.cuerpo.id,
    });
    expect(r.estado).toBe(409);
    expect(r.cuerpo.error.codigo).toBe('REGISTRO_CON_MOVIMIENTOS');
    expect(
      (await ctx.prisma.cliente.findUniqueOrThrow({ where: { id: nueva.id } })).usuarioId,
    ).toBe(usuario.id);
  });

  it('al agregar, reconoce por el nombre a los clientes que ya existen (como el Gestor)', async () => {
    const { n: admin } = await conectar(ctx, 'admin');
    const crear = async (c: Record<string, string>) => {
      const r = await admin.post('/clientes', c);
      expect(r.estado, JSON.stringify(r.cuerpo)).toBe(201);
      return r.cuerpo.id as string;
    };
    const lisbeth = await crear({
      nombre: 'Lisbeth',
      responsable: 'Cliente',
      whatsapp: '+58 414 5556677',
    });
    const deFelix = await crear({
      nombre: 'Lísbeth',
      responsable: 'Felix Str.',
      whatsapp: '584241112233',
    });
    await crear({ nombre: 'Lisbeth Gómez', responsable: 'Cliente', telegram: '@lis_gomez' });
    await crear({ nombre: 'Maria', responsable: 'Cliente' });

    const r = await admin.get('/clientes/coincidencias?nombre=  LISBETH ');
    expect(r.estado).toBe(200);
    const lista = r.cuerpo as { id: string; exacto: boolean; responsable: string }[];
    // Exactos primero (sin importar mayúsculas ni tildes); luego el que empieza con ese nombre.
    expect(
      lista
        .filter((c) => c.exacto)
        .map((c) => c.id)
        .sort(),
    ).toEqual([lisbeth, deFelix].sort());
    expect(lista).toHaveLength(3);
    expect(lista.find((c) => c.id === lisbeth)).toMatchObject({
      responsable: 'Cliente',
      whatsapp: '+584145556677',
      registrado: false,
      servicios: [],
    });
    expect(lista.find((c) => c.id === deFelix)).toMatchObject({ responsable: 'Felix Str.' });
    expect(lista.at(-1)).toMatchObject({
      nombre: 'Lisbeth Gómez',
      exacto: false,
      telegram: 'lis_gomez',
    });

    // Con el nombre completo, solo el exacto.
    const completo = await admin.get('/clientes/coincidencias?nombre=lisbeth gomez');
    expect(completo.cuerpo).toHaveLength(1);
    expect((await admin.get('/clientes/coincidencias?nombre=x')).cuerpo).toEqual([]);
    expect((await admin.get('/clientes/coincidencias?nombre=Nadie')).cuerpo).toEqual([]);
  });

  it('invita a su panel a un cliente que ya existe, con el correo escrito al invitar', async () => {
    const { n: admin } = await conectar(ctx, 'admin');
    const sinCorreo = (await admin.post('/clientes', { nombre: 'Rosa Sin Correo' })).cuerpo.id;
    const conCorreo = (
      await admin.post('/clientes', { nombre: 'Rosa Con Correo', correo: 'rosa@example.com' })
    ).cuerpo.id;

    // Sin correo en la ficha ni al invitar: se pide.
    expect((await admin.post(`/clientes/${sinCorreo}/invitar`, {})).cuerpo.error.codigo).toBe(
      'CLIENTE_SIN_CORREO',
    );
    // El correo escrito se guarda en la ficha y la cuenta queda ligada a ella.
    const ok = await admin.post(`/clientes/${sinCorreo}/invitar`, { correo: 'Rosa2@Example.com' });
    expect(ok.estado, JSON.stringify(ok.cuerpo)).toBe(200);
    expect(ok.cuerpo).toMatchObject({ correo: 'rosa2@example.com', tieneAcceso: true });
    const usuario = await ctx.prisma.usuario.findUniqueOrThrow({
      where: { correo: 'rosa2@example.com' },
    });
    expect(usuario.rol).toBe('cliente');
    expect(
      (await ctx.prisma.cliente.findUniqueOrThrow({ where: { id: sinCorreo } })).usuarioId,
    ).toBe(usuario.id);

    // Si la ficha ya tiene otro correo, no se cambia.
    const otro = await admin.post(`/clientes/${conCorreo}/invitar`, { correo: 'otra@example.com' });
    expect(otro.cuerpo.error.codigo).toBe('CLIENTE_OTRO_CORREO');
    expect((await ctx.prisma.cliente.findUniqueOrThrow({ where: { id: conCorreo } })).correo).toBe(
      'rosa@example.com',
    );
    // Con el mismo correo (o sin escribirlo) se invita normal.
    expect(
      (await admin.post(`/clientes/${conCorreo}/invitar`, { correo: 'rosa@example.com' })).estado,
    ).toBe(200);
  });

  it('el cliente con acceso no pierde su correo desde el equipo y "todos" lista archivados', async () => {
    const { n: admin } = await conectar(ctx, 'admin');
    const { n: cliente } = await conectar(ctx, 'cliente');
    const propio = await cliente.get('/mi/resumen');
    const id = propio.cuerpo.cliente.id as string;

    const borrar = await admin.patch(`/clientes/${id}`, { correo: '' });
    expect(borrar.estado).toBe(409);

    await admin.post(`/clientes/${id}/archivar`, { motivo: 'Prueba de archivo' });
    expect((await admin.get('/clientes')).cuerpo.total).toBe(0);
    expect((await admin.get('/clientes?estado=todos')).cuerpo.total).toBe(1);
  });
});
