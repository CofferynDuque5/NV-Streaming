import { Inject, Injectable } from '@nestjs/common';
import type { Factura, Moneda, PrismaClient, Suscripcion } from '@nv/db';
import { type Cotizacion, REGLAS_COBRO } from '@nv/shared';
import { exigirStock } from '../cuentas/stock-cuentas.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { INCLUIR_PLAN, type PlanCompleto } from '../catalogo/catalogo.service.js';
import { Cifrador } from '../comun/cripto.js';
import { ClientesService } from '../clientes/clientes.service.js';
import { FacturacionService } from '../cobros/facturacion.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { ErrorApp } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import type { Dec } from '../dinero/dinero.js';
import { suscripcionPublica } from './presentacion.js';
import { exigirGestionDelCliente } from './canal-revendedor.js';
import { type Tx, transicionInvalida, type ResultadoAlta } from './suscripciones-comun.js';
import { SuscripcionesService } from './suscripciones.service.js';

/**
 * Cotizar, dar de alta y renovar: todo lo que emite la factura de una
 * suscripción. El período empieza cuando se paga (ver SuscripcionesService).
 */
@Injectable()
export class ContratacionService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(FacturacionService) private readonly facturacion: FacturacionService,
    @Inject(ClientesService) private readonly clientes: ClientesService,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(SuscripcionesService) private readonly suscripciones: SuscripcionesService,
  ) {}

  /** Precio final de un plan en una moneda, con cupón, sin guardar nada. */
  async cotizar(
    auth: ContextoAuth,
    e: { planId: string; moneda: Moneda; cupon?: string | undefined; clienteId?: string },
  ): Promise<Cotizacion> {
    return this.prisma.$transaction(async (tx) => {
      const plan = await this.suscripciones.planContratable(tx, auth, e.planId);
      const clienteId =
        auth.usuario.rol === 'cliente'
          ? (await this.clientes.deUsuario(auth.usuario, tx)).id
          : (e.clienteId ?? null);
      const c = await this.facturacion.calcular(tx, {
        plan,
        moneda: e.moneda,
        concepto: 'alta',
        cupon: e.cupon ?? null,
        clienteId,
      });
      return this.facturacion.cotizacion(c);
    });
  }

  /** Alta: la suscripción nace pendiente de pago con su factura. */
  async crear(
    auth: ContextoAuth,
    e: { clienteId?: string; planId: string; moneda: Moneda; cupon?: string | undefined },
    cliente: InfoCliente,
  ): Promise<ResultadoAlta> {
    return this.prisma.$transaction(async (tx) => {
      const titular =
        auth.usuario.rol === 'cliente'
          ? await this.clientes.deUsuario(auth.usuario, tx)
          : await this.clientes.exigirAlcance(auth, e.clienteId ?? '', tx);
      if (titular.estado !== 'activo') {
        throw new ErrorApp(
          409,
          'CLIENTE_ARCHIVADO',
          'El cliente está archivado; reactívalo primero.',
        );
      }
      // Serializa las altas del mismo cliente para que el límite de pendientes se cumpla.
      await tx.$queryRaw`SELECT id FROM clientes WHERE id = ${titular.id}::uuid FOR UPDATE`;
      const pendientes = await tx.suscripcion.count({
        where: { clienteId: titular.id, estado: 'pendiente_pago' },
      });
      if (pendientes >= REGLAS_COBRO.pendientesPorCliente) {
        throw new ErrorApp(
          409,
          'DEMASIADAS_PENDIENTES',
          `Hay ${pendientes} suscripciones esperando pago. Paga o cancela alguna antes de contratar otra.`,
        );
      }
      const plan = await this.suscripciones.planContratable(tx, auth, e.planId);
      const { s, factura } = await this.alta(tx, auth, {
        clienteId: titular.id,
        plan,
        moneda: e.moneda,
        cupon: e.cupon ?? null,
        pedidoId: null,
        cliente,
      });
      return {
        suscripcion: suscripcionPublica(await this.suscripciones.cargar(tx, s.id), this.cifrador),
        factura: {
          id: factura.id,
          numero: `NV-${String(factura.numero).padStart(6, '0')}`,
          estado: factura.estado,
        },
      };
    });
  }

  /**
   * Alta de un plan dentro de un pedido del carrito (en la transacción del
   * pedido, que ya bloqueó al cliente y comprobó sus límites).
   */
  async altaDePedido(
    tx: Tx,
    auth: ContextoAuth,
    e: {
      clienteId: string;
      planId: string;
      moneda: Moneda;
      cupon: string | null;
      pedidoId: string;
      cliente: InfoCliente;
      /** Datos que escribió el cliente (ID de jugador…), ya revisados. */
      datosCliente?: Record<string, string> | null;
      /** Descuento de combo de esta línea, en `moneda`. */
      descuentoCombo?: Dec | null;
    },
  ): Promise<Factura> {
    const plan = await this.suscripciones.planContratable(tx, auth, e.planId);
    const { factura } = await this.alta(tx, auth, { ...e, plan });
    return factura;
  }

  /** Crea la suscripción pendiente de pago con su factura de alta, y la audita. */
  private async alta(
    tx: Tx,
    auth: ContextoAuth,
    e: {
      clienteId: string;
      plan: PlanCompleto;
      moneda: Moneda;
      cupon: string | null;
      pedidoId: string | null;
      cliente: InfoCliente;
      datosCliente?: Record<string, string> | null;
      descuentoCombo?: Dec | null;
    },
  ): Promise<{ s: Suscripcion; factura: Factura }> {
    const { plan } = e;
    // Lo que compra un cliente en la web se entrega de Plataformas: sin stock vigente, no se vende.
    if (auth.usuario.rol === 'cliente') await exigirStock(tx, plan.id);
    const s = await tx.suscripcion.create({
      data: {
        clienteId: e.clienteId,
        planId: plan.id,
        moneda: e.moneda,
        creadoPorId: auth.usuario.id,
        ...(e.datosCliente && Object.keys(e.datosCliente).length > 0
          ? { datosCliente: e.datosCliente }
          : {}),
      },
    });
    await this.suscripciones.evento(tx, s.id, 'alta', auth.usuario.id, null, {
      planId: plan.id,
      moneda: e.moneda,
      ...(e.pedidoId ? { pedidoId: e.pedidoId } : {}),
    });
    const factura = await this.facturacion.emitir(tx, {
      clienteId: e.clienteId,
      suscripcionId: s.id,
      plan,
      moneda: e.moneda,
      concepto: 'alta',
      cupon: e.cupon,
      actorId: auth.usuario.id,
      pedidoId: e.pedidoId,
      descuentoCombo: e.descuentoCombo ?? null,
    });
    await this.auditoria.registrar(
      {
        actorId: auth.usuario.id,
        accion: 'suscripcion.creada',
        entidad: 'suscripcion',
        entidadId: s.id,
        despues: {
          clienteId: e.clienteId,
          planId: plan.id,
          moneda: e.moneda,
          facturaId: factura.id,
          total: factura.total.toFixed(2),
          cupon: e.cupon,
          ...(e.pedidoId ? { pedidoId: e.pedidoId } : {}),
        },
        cliente: e.cliente,
      },
      tx,
    );
    if (factura.estado === 'pagada')
      await this.suscripciones.aplicarPago(tx, factura, auth.usuario.id);
    return { s, factura };
  }

  /** Emite la factura de renovación. El periodo se extiende cuando se paga. */
  async renovar(
    auth: ContextoAuth,
    id: string,
    e: { moneda?: Moneda | undefined; periodos?: number; desde?: 'vencimiento' | 'hoy' },
    cliente: InfoCliente,
  ): Promise<ResultadoAlta> {
    return this.prisma.$transaction(async (tx) => {
      const s = await this.suscripciones.bloquear(tx, auth, id);
      exigirGestionDelCliente(auth, s);
      // Cortada antes de tiempo por el equipo: solo el equipo la reactiva.
      if (
        s.motivoSuspension &&
        (auth.usuario.rol === 'cliente' || auth.usuario.rol === 'revendedor')
      ) {
        throw new ErrorApp(
          409,
          'SUSPENDIDA_POR_EQUIPO',
          `Esta suscripción está suspendida: ${s.motivoSuspension}. Escríbenos para revisarla.`,
        );
      }
      const factura = await this.facturarRenovacion(
        tx,
        s,
        e.moneda ?? s.moneda,
        auth.usuario.id,
        cliente,
        { periodos: e.periodos ?? 1, desdeHoy: e.desde === 'hoy' },
      );
      return {
        suscripcion: suscripcionPublica(await this.suscripciones.cargar(tx, id), this.cifrador),
        factura: {
          id: factura.id,
          numero: `NV-${String(factura.numero).padStart(6, '0')}`,
          estado: factura.estado,
        },
      };
    });
  }

  /**
   * Reglas de una renovación (manual o automática): comprueba el estado y el
   * plan, emite la factura y la audita. Exige la fila de la suscripción
   * bloqueada en la misma transacción. `actorId` nulo = la emite el sistema.
   */
  async facturarRenovacion(
    tx: Tx,
    s: Suscripcion,
    monedaFactura: Moneda,
    actorId: string | null,
    cliente?: InfoCliente,
    opciones: { periodos: number; desdeHoy: boolean } = { periodos: 1, desdeHoy: false },
  ): Promise<Factura> {
    if (!['activa', 'en_gracia', 'suspendida', 'vencida'].includes(s.estado)) {
      throw transicionInvalida(
        s.estado === 'pausada'
          ? 'Reanuda la suscripción antes de renovarla.'
          : 'Solo se renuevan suscripciones activas, en gracia, suspendidas o vencidas.',
      );
    }
    if (s.cancelarAlVencer) {
      throw transicionInvalida('Tiene una cancelación programada: reviértela antes de renovar.');
    }
    const plan = await tx.plan.findUnique({ where: { id: s.planId }, include: INCLUIR_PLAN });
    if (!plan || !plan.renovable || !plan.activo) {
      throw new ErrorApp(
        409,
        'PLAN_NO_RENOVABLE',
        'Este plan ya no se puede renovar. Contrata otro plan.',
      );
    }
    const factura = await this.facturacion.emitir(tx, {
      clienteId: s.clienteId,
      suscripcionId: s.id,
      plan,
      moneda: monedaFactura,
      concepto: 'renovacion',
      actorId,
      periodos: opciones.periodos,
      desdeHoy: opciones.desdeHoy,
      // Precio acordado (p. ej. el que tenía en el Gestor); sin él, el del plan.
      precioUnitario: await this.facturacion.precioAcordado(tx, plan, s.precioUsd, monedaFactura),
    });
    if (monedaFactura !== s.moneda) {
      await tx.suscripcion.update({ where: { id: s.id }, data: { moneda: monedaFactura } });
    }
    await this.auditoria.registrar(
      {
        actorId,
        accion: 'suscripcion.renovacion_facturada',
        entidad: 'suscripcion',
        entidadId: s.id,
        despues: {
          facturaId: factura.id,
          total: factura.total.toFixed(2),
          moneda: monedaFactura,
          ...(opciones.periodos > 1 ? { periodos: opciones.periodos } : {}),
          ...(opciones.desdeHoy ? { desde: 'hoy' } : {}),
          ...(actorId ? {} : { automatica: true }),
        },
        ...(cliente ? { cliente } : {}),
      },
      tx,
    );
    if (factura.estado === 'pagada') await this.suscripciones.aplicarPago(tx, factura, actorId);
    return factura;
  }
}
