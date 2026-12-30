import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Cifrador } from '../../src/comun/cripto.js';
import { descifrarDatosSecretos } from '../../src/comun/datos-cliente.js';
import { ProteccionDatosService } from '../../src/seguridad/proteccion-datos.service.js';
import {
  RotacionCifradoService,
  TABLAS_CIFRADAS,
} from '../../src/seguridad/rotacion-cifrado.service.js';
import { conectar, type Contexto, crearContexto, limpiar, prepararCatalogo } from './ayudas.js';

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

const DATOS = { 'correo-cuenta': 'yo@correo.com', 'clave-cuenta': 'Secreta123' };

/** Una cuenta con PIN, un código de inventario y una suscripción con datos en claro (de antes). */
async function escenario() {
  const admin = await conectar(ctx, 'admin');
  const cliente = await conectar(ctx, 'cliente');
  const catalogo = await prepararCatalogo(admin.n);
  await ctx.prisma.servicio.update({
    where: { id: catalogo.servicioId },
    data: {
      datosRequeridos: [
        { clave: 'correo-cuenta', etiqueta: 'Correo de tu cuenta', tipo: 'correo' },
        { clave: 'clave-cuenta', etiqueta: 'Contraseña de tu cuenta', tipo: 'clave' },
      ],
    },
  });
  const cuenta = await admin.n.post('/cuentas', {
    servicioId: catalogo.servicioId,
    usuario: 'Maria.Cine@Example.com',
    clave: 'Clave-Cuenta-1',
    perfiles: 2,
  });
  expect(cuenta.estado).toBe(201);
  const plan = await ctx.prisma.plan.findFirstOrThrow({
    where: { servicioId: catalogo.servicioId },
  });
  const perfil = await ctx.prisma.cliente.create({
    data: { usuarioId: cliente.usuario.id, nombre: 'Yo', correo: 'cliente@nv.test' },
  });

  const suscripcion = await ctx.prisma.suscripcion.create({
    data: {
      clienteId: perfil.id,
      planId: plan.id,
      moneda: 'USD',
      inicioEn: new Date(),
      datosCliente: DATOS,
    },
  });
  return { admin, cliente, catalogo, cuenta: cuenta.cuerpo, suscripcion, perfil };
}

describe('Datos de compra que estaban en claro', () => {
  it('se cifran una sola vez y se siguen viendo igual en el panel', async () => {
    const e = await escenario();
    const proteccion = ctx.app.get(ProteccionDatosService);
    expect(await proteccion.cifrarPendientes()).toBe(1);

    const s = await ctx.prisma.suscripcion.findUniqueOrThrow({ where: { id: e.suscripcion.id } });
    const guardado = s.datosCliente as Record<string, string>;
    expect(guardado['correo-cuenta']).toMatch(/^nv-privado:v1\./);
    expect(guardado['clave-cuenta']).toMatch(/^nv-cifrado:v1\./);
    expect(descifrarDatosSecretos(ctx.app.get(Cifrador), s.clienteId, guardado)).toEqual(DATOS);

    // Repetirlo no cambia nada.
    expect(await proteccion.cifrarPendientes()).toBe(0);
    const detalle = await e.admin.n.get(`/suscripciones/${s.id}`);
    expect(detalle.cuerpo.datosCliente).toEqual([
      { etiqueta: 'Correo de tu cuenta', valor: 'yo@correo.com' },
      { etiqueta: 'Contraseña de tu cuenta', valor: '•••••• (guardada cifrada)' },
    ]);
  });
});

describe('Cambio de CLAVE_CIFRADO', () => {
  it('conoce todas las columnas cifradas de la base', async () => {
    const columnas = await ctx.prisma.$queryRaw<{ tabla: string; columna: string }[]>`
      SELECT table_name::text AS tabla, column_name::text AS columna
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND (column_name LIKE '%cifrad%' OR column_name LIKE 'totp_secreto%')`;
    const conocidas = new Set(
      TABLAS_CIFRADAS.flatMap((t) => Object.keys(t.columnas).map((c) => `${t.tabla}.${c}`)),
    );
    expect(columnas.length).toBeGreaterThan(15);
    expect(columnas.map((c) => `${c.tabla}.${c.columna}`).filter((c) => !conocidas.has(c))).toEqual(
      [],
    );
  });

  it('vuelve a cifrar todo, recalcula huellas y deja de necesitar la clave vieja', async () => {
    const e = await escenario();
    await ctx.app.get(ProteccionDatosService).cifrarPendientes();
    const vieja = ctx.app.get(Cifrador);
    const usuarioId = e.admin.usuario.id;
    await ctx.prisma.usuario.update({
      where: { id: usuarioId },
      data: { totpSecreto: vieja.cifrar('SECRETO2FA', `usuarios.totp_secreto:${usuarioId}`) },
    });
    // Repetida del Gestor: su huella no es la del correo a secas.
    const repetidaId = randomUUID();
    const { servicioId } = e.catalogo;
    const huellaRepetida = (c: Cifrador) =>
      c.huella('maria.cine@example.com\u0000gestor:abc', 'cuenta:usuario');
    await ctx.prisma.cuentaServicio.create({
      data: {
        id: repetidaId,
        servicioId,
        usuarioCifrado: vieja.cifrar('Maria.Cine@Example.com', `cuenta:${repetidaId}:usuario`),
        usuarioHuella: huellaRepetida(vieja),
        pista: 'ma•••',
        claveCifrada: vieja.cifrar('otra', `cuenta:${repetidaId}:clave`),
      },
    });
    await ctx.prisma.loteGestor.create({
      data: {
        plataformaOrigen: 'netflix',
        plataformaNombre: 'Netflix',
        servicioId,
        planId: e.suscripcion.planId,
        cuadre: {},
        registros: {
          create: {
            tipo: 'cuenta',
            origenId: 'abc',
            entidad: 'cuenta_servicio',
            entidadId: repetidaId,
          },
        },
      },
    });

    const claveNueva = randomBytes(32);
    const claveVieja = Buffer.from(ctx.entorno.CLAVE_CIFRADO, 'base64');
    const nueva = new Cifrador(claveNueva, 'k2', { k1: claveVieja });
    const rotacion = new RotacionCifradoService(ctx.prisma, nueva);
    const r = await rotacion.rotar();
    expect(r.pendientes).toEqual({});
    expect(r.huellas).toBe(2);
    expect(r.recifrados).toMatchObject({ usuarios: 1, suscripciones: 1 });

    // Solo con la clave nueva se lee todo.
    const sola = new Cifrador(claveNueva, 'k2');
    const s = await ctx.prisma.suscripcion.findUniqueOrThrow({ where: { id: e.suscripcion.id } });
    expect(
      descifrarDatosSecretos(sola, s.clienteId, s.datosCliente as Record<string, string>),
    ).toEqual(DATOS);
    const c = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: e.cuenta.id } });
    expect(sola.descifrar(c.claveCifrada, `cuenta:${c.id}:clave`)).toBe('Clave-Cuenta-1');
    expect(c.usuarioHuella).toBe(sola.huella('maria.cine@example.com', 'cuenta:usuario'));
    const rep = await ctx.prisma.cuentaServicio.findUniqueOrThrow({ where: { id: repetidaId } });
    expect(rep.usuarioHuella).toBe(huellaRepetida(sola));
    const u = await ctx.prisma.usuario.findUniqueOrThrow({ where: { id: usuarioId } });
    expect(sola.descifrar(u.totpSecreto!, `usuarios.totp_secreto:${usuarioId}`)).toBe('SECRETO2FA');

    // Repetir no vuelve a tocar nada.
    expect(await rotacion.rotar()).toEqual({ recifrados: {}, huellas: 0, pendientes: {} });
  });

  it('avisa si queda algo con la clave vieja donde no lo espera', async () => {
    const vieja = ctx.app.get(Cifrador);
    const servicio = await conectar(ctx, 'admin');
    await ctx.prisma.usuario.update({
      where: { id: servicio.usuario.id },
      data: { nombre: vieja.cifrar('x', 'otro') },
    });
    const nueva = new Cifrador(randomBytes(32), 'k2', {
      k1: Buffer.from(ctx.entorno.CLAVE_CIFRADO, 'base64'),
    });
    const r = await new RotacionCifradoService(ctx.prisma, nueva).rotar();
    expect(r.pendientes).toEqual({ 'usuarios.nombre': 1 });
  });
});
