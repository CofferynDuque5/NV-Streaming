import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { VERSION_TERMINOS_CREDITO } from '@nv/shared';
import { ConfigAutomatizacionesService } from '../../src/automatizaciones/configuracion.service.js';
import { EjecutorAutomatizacionesService } from '../../src/automatizaciones/ejecutor.service.js';
import { inicioDiaCaracas } from '../../src/automatizaciones/horario.js';
import { TrabajosService } from '../../src/automatizaciones/trabajos.service.js';
import { MOTIVO_CORTE_CREDITO } from '../../src/revendedores/credito.service.js';
import {
  conectar,
  type Contexto,
  crearContexto,
  hoy,
  limpiar,
  type Navegador,
  PNG_1X1,
  prepararCatalogo,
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

const HORA = 3600_000;

/** Nivel Plata con 10 USD de crédito a 15 días, plan a 4 USD y una cuenta con perfiles libres. */
async function escenario(opciones: { alcance?: 'credito' | 'todas'; encendida?: boolean } = {}) {
  const admin = (await conectar(ctx, 'admin')).n;
  const operador = (await conectar(ctx, 'operador')).n;
  const catalogo = await prepararCatalogo(admin);
  await ctx.prisma.proveedor.updateMany({
    data: { permiteReventa: true, adaptador: 'manual' },
  });
  await admin.patch(`/catalogo/planes/${catalogo.planId}`, { revendible: true });
  const nivel = await admin.post('/revendedores/niveles', {
    nombre: 'Plata',
    creditoUsd: '10',
    creditoDias: 15,
  });
  expect(nivel.cuerpo).toMatchObject({ creditoUsd: '10.00', creditoDias: 15 });
  await admin.pedir('PUT', '/revendedores/precios', {
    planId: catalogo.planId,
    nivelId: nivel.cuerpo.id,
    precioUsd: '4',
  });
  await ctx.app.get(ConfigAutomatizacionesService).asegurar();
  await ctx.prisma.automatizacion.update({
    where: { tipo: 'corte_credito_revendedor' },
    data: {
      activa: opciones.encendida ?? true,
      parametros: { hora: 22, alcance: opciones.alcance ?? 'credito' },
    },
  });
  const cuenta = await operador.post('/cuentas', {
    servicioId: catalogo.servicioId,
    usuario: 'credito.cine@example.com',
    clave: 'Clave-Secreta-123',
    perfiles: 4,
    facturaEn: new Date(Date.now() + 60 * 24 * HORA).toISOString().slice(0, 10),
  });
  expect(cuenta.estado).toBe(201);
  await operador.post('/cuentas/entrega-web/aptos', {
    perfilIds: (cuenta.cuerpo.listaPerfiles as { id: string }[]).map((p) => p.id),
    apto: true,
  });

  const { usuario, n } = await conectar(ctx, 'cliente');
  const sol = await n.post('/revendedor/solicitud', {
    nombreComercial: 'Tienda Crédito',
    telefono: '+58 414 000 0000',
  });
  const id = sol.cuerpo.id as string;
  await admin.post(`/revendedores/${id}/aprobar`, { nivelId: nivel.cuerpo.id });
  await n.entrarCompleto(usuario.correo);
  return { ...catalogo, admin, operador, n, id, nivelId: nivel.cuerpo.id as string };
}
type Escenario = Awaited<ReturnType<typeof escenario>>;

const CONDICIONES = {
  acepto: true,
  limiteUsd: '10.00',
  dias: 15,
  hora: 22,
  alcance: 'credito',
  terminosVersion: VERSION_TERMINOS_CREDITO,
};

const aceptar = (n: Navegador, cambios: Record<string, unknown> = {}) =>
  n.post('/revendedor/credito/aceptar', { ...CONDICIONES, ...cambios });

const comprar = (e: Escenario, nombre: string, usarCredito?: boolean) =>
  e.n.post('/revendedor/compras', {
    tipo: 'alta',
    planId: e.planId,
    cliente: { nombre },
    claveIdempotencia: randomUUID(),
    ...(usarCredito === undefined ? {} : { usarCredito }),
  });

const reportar = (e: Escenario, monto: string, campos: Record<string, string> = {}) =>
  e.n.formulario(
    '/revendedor/recargas',
    { metodoCobroId: e.zelleId, moneda: 'USD', monto, fechaPago: hoy(), ...campos },
    { campo: 'comprobante', nombre: 'r.png', tipo: 'image/png', contenido: PNG_1X1 },
  );

async function recargar(e: Escenario, monto: string, campos: Record<string, string> = {}) {
  const rec = await reportar(e, monto, campos);
  expect(rec.estado).toBe(201);
  const ok = await e.operador.post(`/recargas-saldo/${rec.cuerpo.id}/confirmar`, {
    montoRecibido: monto,
  });
  expect(ok.estado).toBe(200);
  return ok.cuerpo;
}

const credito = async (e: Escenario) => (await e.n.get('/revendedor/credito')).cuerpo;
const guardado = () =>
  ctx.prisma.creditoRevendedor.findFirstOrThrow({ orderBy: { creadoEn: 'desc' } });

const ejecutar = (tipo: 'corte_credito_revendedor' | 'aviso_credito_revendedor', ahora: Date) =>
  ctx.app.get(EjecutorAutomatizacionesService).ejecutar(tipo, { disparo: 'programada', ahora });

const procesarCola = () => ctx.app.get(TrabajosService).procesarTodo();

const sub = async (hecha: { cuerpo: { compra: { id: string } } }) =>
  (
    await ctx.prisma.compraRevendedor.findUniqueOrThrow({
      where: { id: hecha.cuerpo.compra.id },
      include: { suscripcion: { include: { perfilCuenta: true } } },
    })
  ).suscripcion;

describe('usar el crédito', () => {
  it('apagada no se ofrece ni se puede aceptar, y sin aceptarla no se compra', async () => {
    const e = await escenario({ encendida: false });
    expect(await credito(e)).toMatchObject({ situacion: 'no_ofrecida', disponibleUsd: '0.00' });
    expect((await aceptar(e.n)).cuerpo.error.codigo).toBe('CREDITO_NO_DISPONIBLE');
    await ctx.prisma.automatizacion.update({
      where: { tipo: 'corte_credito_revendedor' },
      data: { activa: true },
    });
    expect(await credito(e)).toMatchObject({ situacion: 'por_aceptar', limiteUsd: '10.00' });
    expect((await comprar(e, 'Ana', true)).cuerpo.error.codigo).toBe('CREDITO_SIN_ACEPTAR');
    expect(await ctx.prisma.compraRevendedor.count()).toBe(0);
  });

  it('hay que aceptar justo las condiciones vigentes', async () => {
    const e = await escenario();
    expect((await aceptar(e.n, { acepto: false })).estado).toBe(400);
    for (const cambio of [
      { limiteUsd: '99.00' },
      { dias: 30 },
      { hora: 9 },
      { alcance: 'todas' },
    ]) {
      expect((await aceptar(e.n, cambio)).cuerpo.error.codigo).toBe('CONDICIONES_CAMBIARON');
    }
    expect((await aceptar(e.n)).cuerpo).toMatchObject({ situacion: 'abierta', venceEn: null });
    expect((await aceptar(e.n)).cuerpo.error.codigo).toBe('CREDITO_YA_ABIERTO');
    // Lo aceptado no cambia aunque cambie el nivel.
    await e.admin.patch(`/revendedores/niveles/${e.nivelId}`, { creditoUsd: '3', creditoDias: 5 });
    expect(await credito(e)).toMatchObject({ limiteUsd: '10.00', dias: 15 });
    expect(
      (await e.admin.patch(`/revendedores/niveles/${e.nivelId}`, { creditoDias: 31 })).estado,
    ).toBe(400);
  });

  it('pone solo lo que falta, fija la fecha con la primera compra y respeta el límite', async () => {
    const e = await escenario();
    await aceptar(e.n);
    await recargar(e, '3');
    // Sin pedirlo no toca el crédito.
    expect((await comprar(e, 'Ana')).cuerpo.error.codigo).toBe('SALDO_INSUFICIENTE');
    const una = await comprar(e, 'Ana', true);
    expect(una.estado).toBe(201);
    expect(una.cuerpo.saldoUsd).toBe('0.00');
    const vence = new Date(inicioDiaCaracas(new Date(), 15).getTime() + 22 * HORA).toISOString();
    expect(await credito(e)).toMatchObject({
      deudaUsd: '1.00',
      disponibleUsd: '9.00',
      venceEn: vence,
    });
    // El dólar prestado no cuenta como dinero que entró.
    expect((await e.n.get('/revendedor/saldo')).cuerpo.ultimos30Dias).toEqual({
      entradasUsd: '3.00',
      salidasUsd: '4.00',
    });
    expect((await comprar(e, 'Beto', true)).estado).toBe(201);
    expect((await comprar(e, 'Caro', true)).estado).toBe(201);
    // Debe 9: la cuarta necesita 4 y solo queda 1.
    expect((await comprar(e, 'Dani', true)).cuerpo.error.codigo).toBe('CREDITO_INSUFICIENTE');
    expect((await guardado()).venceEn!.toISOString()).toBe(vence);
    const movimientos = await ctx.prisma.movimientoSaldo.findMany({
      where: { revendedorId: e.id },
    });
    const suma = movimientos.reduce((t, m) => t + Number(m.montoUsd), 0);
    expect(suma).toBe(0);
    expect(movimientos.every((m) => !m.saldoResultanteUsd.isNegative())).toBe(true);
  });

  it('dos compras a la vez no pasan del límite', async () => {
    const e = await escenario();
    await aceptar(e.n);
    const r = await Promise.all(
      ['A1', 'B1', 'C1', 'D1'].map((x) => comprar(e, `Cliente ${x}`, true)),
    );
    expect(r.filter((x) => x.estado === 201)).toHaveLength(2);
    expect(await credito(e)).toMatchObject({ deudaUsd: '8.00' });
  });

  it('otros roles no lo ven ni lo cambian; el equipo lo bloquea con motivo', async () => {
    const e = await escenario();
    const ventas = (await conectar(ctx, 'ventas')).n;
    const cliente = (await conectar(ctx, 'cliente')).n;
    for (const n of [ventas, cliente, e.n]) {
      expect(
        (await n.pedir('PUT', `/revendedores/${e.id}/credito/bloqueo`, { bloqueado: false }))
          .estado,
      ).toBe(403);
    }
    expect((await cliente.get('/revendedor/credito')).estado).toBe(403);
    expect((await cliente.get(`/revendedores/${e.id}/credito`)).estado).toBe(403);
    await aceptar(e.n);
    const ruta = `/revendedores/${e.id}/credito/bloqueo`;
    expect((await e.admin.pedir('PUT', ruta, { bloqueado: true })).estado).toBe(400);
    const b = await e.admin.pedir('PUT', ruta, { bloqueado: true, motivo: 'Revisión de cuenta' });
    expect(b.cuerpo).toMatchObject({ situacion: 'bloqueada', motivoBloqueo: 'Revisión de cuenta' });
    expect((await comprar(e, 'Ana', true)).cuerpo.error.codigo).toBe('CREDITO_BLOQUEADO');
    await e.admin.pedir('PUT', ruta, { bloqueado: false });
    expect((await comprar(e, 'Ana', true)).estado).toBe(201);
  });
});

describe('pagar el crédito', () => {
  it('una recarga paga primero la deuda; al saldarla se cierra y hay que aceptar otra vez', async () => {
    const e = await escenario();
    await aceptar(e.n);
    await comprar(e, 'Ana', true);
    await recargar(e, '1.50');
    expect(await credito(e)).toMatchObject({ situacion: 'abierta', deudaUsd: '2.50' });
    await recargar(e, '5');
    expect(await credito(e)).toMatchObject({ situacion: 'por_aceptar', deudaUsd: '0.00' });
    expect((await e.n.get('/revendedor/saldo')).cuerpo.saldoUsd).toBe('2.50');
    await procesarCola();
    // Una fila por canal, haya salido u omitido.
    const avisos = await ctx.prisma.notificacion.findMany({
      where: { plantilla: 'creditoPagado' },
      select: { canal: true, estado: true },
      orderBy: { canal: 'asc' },
    });
    expect(avisos).toEqual([
      { canal: 'correo', estado: 'enviada' },
      { canal: 'whatsapp', estado: 'omitida' },
      { canal: 'telegram', estado: 'omitida' },
    ]);
  });

  it('la recarga para renovar renueva primero y lo que sobra paga', async () => {
    const e = await escenario();
    await aceptar(e.n);
    const s = await sub(await comprar(e, 'Ana', true));
    const rec = await recargar(e, '5', { renovarIds: s.id });
    expect(rec.renovacionResultado ?? rec.renovar?.resultado).toMatch(/Se renovó 1/);
    expect(await credito(e)).toMatchObject({ deudaUsd: '3.00' });
    expect((await e.n.get('/revendedor/saldo')).cuerpo.saldoUsd).toBe('0.00');
  });

  it('reembolsar una compra hecha con crédito baja la deuda', async () => {
    const e = await escenario();
    await aceptar(e.n);
    const c = await comprar(e, 'Ana', true);
    const r = await e.admin.post(`/revendedores/compras/${c.cuerpo.compra.id}/reembolsar`, {
      motivo: 'Compra repetida',
    });
    expect(r.estado).toBe(200);
    expect(await ctx.prisma.creditoRevendedor.findFirst()).toMatchObject({ estado: 'pagado' });
    expect((await e.n.get('/revendedor/saldo')).cuerpo.saldoUsd).toBe('0.00');
  });
});

describe('corte por falta de pago', () => {
  it('corta a la hora exacta solo lo comprado a crédito, bloquea, y al pagar lo devuelve', async () => {
    const e = await escenario();
    await aceptar(e.n);
    await recargar(e, '4');
    const conSaldo = await comprar(e, 'Pagada', true);
    const conCredito = await comprar(e, 'Fiada', true);
    expect((await sub(conCredito)).perfilCuenta).not.toBeNull();
    const vence = (await guardado()).venceEn!;

    await ejecutar('corte_credito_revendedor', new Date(vence.getTime() - 60_000));
    expect((await sub(conCredito)).estado).toBe('activa');

    const r = await ejecutar('corte_credito_revendedor', vence);
    expect(r).toMatchObject({ estado: 'completada', procesados: 1, errores: 0 });
    const cortada = await sub(conCredito);
    expect(cortada).toMatchObject({
      estado: 'suspendida',
      motivoSuspension: MOTIVO_CORTE_CREDITO,
      perfilCuenta: null,
    });
    expect((await sub(conSaldo)).estado).toBe('activa');
    expect(await credito(e)).toMatchObject({ situacion: 'vencida', cuentasCortadas: 1 });
    expect((await e.n.get('/mi/resumen')).cuerpo).not.toHaveProperty('credito');

    // Otra vuelta no repite nada.
    const otra = await ejecutar('corte_credito_revendedor', new Date(vence.getTime() + 300_000));
    expect(otra).toMatchObject({ procesados: 0, errores: 0 });
    expect(
      await ctx.prisma.notificacion.count({
        where: { plantilla: 'creditoCortado', canal: 'correo' },
      }),
    ).toBe(1);

    expect((await comprar(e, 'Otra', true)).cuerpo.error.codigo).toBe('CREDITO_BLOQUEADO');
    // Un abono no basta.
    await recargar(e, '1');
    await procesarCola();
    expect((await sub(conCredito)).estado).toBe('suspendida');
    await recargar(e, '3');
    await procesarCola();
    const devuelta = await sub(conCredito);
    expect(devuelta).toMatchObject({ estado: 'activa', motivoSuspension: null });
    expect(devuelta.perfilCuenta).not.toBeNull();
    // Volver a tener crédito lo decide el equipo.
    expect(await credito(e)).toMatchObject({ situacion: 'bloqueada', deudaUsd: '0.00' });
  });

  it('con alcance «todas» también corta lo pagado con saldo', async () => {
    const e = await escenario({ alcance: 'todas' });
    expect((await aceptar(e.n, { alcance: 'todas' })).estado).toBe(200);
    await recargar(e, '4');
    const conSaldo = await comprar(e, 'Pagada', true);
    await comprar(e, 'Fiada', true);
    const r = await ejecutar('corte_credito_revendedor', (await guardado()).venceEn!);
    expect(r).toMatchObject({ procesados: 2 });
    expect((await sub(conSaldo)).estado).toBe('suspendida');
  });

  it('un pago reportado a tiempo espera la revisión; si se rechaza, se corta', async () => {
    const e = await escenario();
    await aceptar(e.n);
    const c = await comprar(e, 'Fiada', true);
    const rec = await reportar(e, '4');
    const vence = (await guardado()).venceEn!;
    expect(await ejecutar('corte_credito_revendedor', vence)).toMatchObject({
      procesados: 0,
      omitidos: 1,
    });
    expect((await sub(c)).estado).toBe('activa');
    await e.operador.post(`/recargas-saldo/${rec.cuerpo.id}/rechazar`, { motivo: 'No llegó' });
    await ejecutar('corte_credito_revendedor', new Date(vence.getTime() + HORA));
    expect((await sub(c)).estado).toBe('suspendida');
  });

  it('apagar la línea deja de cortar y de prestar', async () => {
    const e = await escenario();
    await aceptar(e.n);
    const c = await comprar(e, 'Fiada', true);
    await ctx.prisma.automatizacion.update({
      where: { tipo: 'corte_credito_revendedor' },
      data: { activa: false },
    });
    await ejecutar(
      'corte_credito_revendedor',
      new Date((await guardado()).venceEn!.getTime() + HORA),
    );
    expect((await sub(c)).estado).toBe('activa');
    expect((await comprar(e, 'Otra', true)).cuerpo.error.codigo).toBe('CREDITO_SIN_ACEPTAR');
  });

  it('avisa los días elegidos y el mismo día, una sola vez por día y no a quien ya pagó', async () => {
    const e = await escenario();
    await aceptar(e.n);
    await comprar(e, 'Fiada', true);
    const dia = (d: number) => new Date(inicioDiaCaracas(new Date(), d).getTime() + 9 * HORA);
    const avisos = () =>
      ctx.prisma.notificacion.count({ where: { plantilla: 'creditoPorVencer', canal: 'correo' } });
    await ejecutar('aviso_credito_revendedor', dia(10));
    expect(await avisos()).toBe(0);
    await ejecutar('aviso_credito_revendedor', dia(12));
    await ejecutar('aviso_credito_revendedor', dia(12));
    expect(await avisos()).toBe(1);
    await ejecutar('aviso_credito_revendedor', dia(15));
    expect(await avisos()).toBe(2);
    await recargar(e, '4');
    await ejecutar('aviso_credito_revendedor', dia(14));
    expect(await avisos()).toBe(2);
  });
});
