import { creditoVencido, exigirCredito, pagarCredito, usarCredito } from './credito.js';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Cliente, CompraRevendedor, Prisma, PrismaClient, Revendedor, Sesion } from '@nv/db';
import {
  type CatalogoMayorista,
  type ComprarEntrada,
  type CompraPublica,
  inicioDiaVenezuela,
  type ListarComprasEntrada,
  type Pagina,
  type RenovarLoteEntrada,
  type ResultadoCompra,
  type ResultadoRenovacionLote,
  type ResumenRevendedor,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { TrabajosService } from '../automatizaciones/trabajos.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { exigirStock, planesAgotados } from '../cuentas/stock-cuentas.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { esUnicoDuplicado } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { solicitarRevocacion } from '../entregas/registro.js';
import { CERO, D, type Dec, redondear } from '../dinero/dinero.js';
import { TasasService } from '../dinero/tasas.service.js';
import { Cifrador } from '../comun/cripto.js';
import { INCLUIR_SUSCRIPCION, suscripcionPublica } from '../suscripciones/presentacion.js';
import { SuscripcionesService } from '../suscripciones/suscripciones.service.js';
import {
  bloquearRevendedor,
  exigirOperativo,
  moverSaldo,
  revendedorPropio,
  type Tx,
  usd,
} from './libro-mayor.js';
import { planRevendible } from './niveles.service.js';
import { TRABAJO_RENOVAR_PAGO_EN_LINEA } from './pago-renovacion.js';
import { compraPublica, INCLUIR_COMPRA } from './presentacion.js';
import { juntarPerfiles, serviciosRenovables, urgente } from './renovables.js';
import { inicioMesVenezuela, RevendedoresService } from './revendedores.service.js';

const DIA_MS = 24 * 3600_000;

/** Lo que hace el sistema en segundo plano no viene de un navegador. */
const CLIENTE_SISTEMA: InfoCliente = {
  ip: null,
  agenteUsuario: null,
  idPeticion: 'trabajo-renovar-pago-en-linea',
};

/**
 * Compras con saldo: el revendedor compra activaciones (altas) o renovaciones
 * al precio mayorista de su nivel. El débito, la compra y la suscripción se
 * escriben en una sola transacción con la fila del revendedor bloqueada, así
 * que compras simultáneas no pueden gastar más saldo del que hay. NV no emite
 * factura al cliente final: le cobra el revendedor.
 */
@Injectable()
export class ComprasService implements OnModuleInit {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(TasasService) private readonly tasas: TasasService,
    @Inject(SuscripcionesService) private readonly suscripciones: SuscripcionesService,
    @Inject(RevendedoresService) private readonly revendedores: RevendedoresService,
    @Inject(TrabajosService) private readonly trabajos: TrabajosService,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
  ) {}

  onModuleInit(): void {
    // Renovación pagada en línea: el pago ya quedó en su saldo; ahora se renuevan los servicios.
    this.trabajos.registrar(TRABAJO_RENOVAR_PAGO_EN_LINEA, async (carga) => {
      const recargaId = typeof carga['recargaId'] === 'string' ? carga['recargaId'] : null;
      if (recargaId) await this.renovarPorRecarga(null, recargaId, CLIENTE_SISTEMA);
    });
  }

  // ── Panel del revendedor ───────────────────────────────────────────────────

  async resumen(auth: ContextoAuth, ahora = new Date()): Promise<ResumenRevendedor> {
    const propio = await revendedorPropio(auth, this.prisma);
    const inicioMes = inicioMesVenezuela(ahora);
    const [revendedor, tasaVes, delMes, hoy, proximos, accesosSinVer, renovables] =
      await Promise.all([
        this.revendedores.obtener(propio.id),
        this.tasas.mapa().then((m) => m.get('VES') ?? null),
        this.prisma.compraRevendedor.aggregate({
          where: { revendedorId: propio.id, estado: 'completada', creadoEn: { gte: inicioMes } },
          _count: { _all: true },
          _sum: { precioUsd: true },
        }),
        this.comprasDeHoy(this.prisma, propio.id, ahora),
        this.prisma.suscripcion.findMany({
          where: {
            cliente: { revendedorId: propio.id },
            estado: { in: ['activa', 'en_gracia'] },
            venceEn: { lte: new Date(ahora.getTime() + 7 * DIA_MS) },
          },
          include: INCLUIR_SUSCRIPCION,
          orderBy: { venceEn: 'asc' },
          take: 8,
        }),
        // El mismo alcance que «Accesos de clientes»: sus compras y los clientes de su cartera.
        this.prisma.entrega.count({
          where: {
            OR: [{ revendedorId: propio.id }, { cliente: { revendedorId: propio.id } }],
            estado: 'entregada',
            vistaEn: null,
            datosCifrados: { not: null },
          },
        }),
        serviciosRenovables(this.prisma, propio, this.cifrador),
      ]);
    return {
      revendedor,
      tasaVes: tasaVes?.toFixed(2) ?? null,
      saldoVes: tasaVes ? redondear(propio.saldoUsd.mul(tasaVes), 'VES').toFixed(2) : null,
      comprasMes: delMes._count._all,
      gastoMesUsd: (delMes._sum.precioUsd ?? CERO).toFixed(2),
      comprasHoy: hoy,
      accesosSinVer,
      renovacionesUrgentes: juntarPerfiles(
        renovables.filter((x) => x.servicio.precioUsd !== null && urgente(x.suscripcion, ahora)),
      ).length,
      proximosVencimientos: proximos.map((s) => suscripcionPublica(s, this.cifrador)),
    };
  }

  /** Planes que el revendedor puede comprar, con el precio de su nivel. */
  async catalogo(auth: ContextoAuth): Promise<CatalogoMayorista> {
    const r = await revendedorPropio(auth, this.prisma);
    const [nivel, tasaVes] = await Promise.all([
      r.nivelId
        ? this.prisma.nivelRevendedor.findUnique({
            where: { id: r.nivelId },
            select: { id: true, nombre: true },
          })
        : null,
      this.tasas.mapa().then((m) => m.get('VES') ?? null),
    ]);
    if (!nivel) return { nivel: null, planes: [], tasaVes: tasaVes?.toFixed(2) ?? null };
    const planes = await this.prisma.plan.findMany({
      where: { ...planRevendible, preciosMayoristas: { some: { nivelId: nivel.id } } },
      include: {
        servicio: {
          select: {
            id: true,
            nombre: true,
            slug: true,
            categoria: true,
            proveedor: { select: { adaptador: true } },
          },
        },
        preciosMayoristas: { where: { nivelId: nivel.id } },
      },
      orderBy: [{ orden: 'asc' }, { precioUsd: 'asc' }],
    });
    const agotados = await planesAgotados(
      this.prisma,
      planes.map((p) => ({ ...p, adaptador: p.servicio.proveedor.adaptador })),
    );
    return {
      nivel,
      tasaVes: tasaVes?.toFixed(2) ?? null,
      planes: planes.map((p) => {
        const precio = p.preciosMayoristas[0]!.precioUsd;
        return {
          id: p.id,
          nombre: p.nombre,
          descripcion: p.descripcion,
          servicio: {
            id: p.servicio.id,
            nombre: p.servicio.nombre,
            slug: p.servicio.slug,
            categoria: p.servicio.categoria,
          },
          tipo: p.tipo,
          duracionCantidad: p.duracionCantidad,
          duracionUnidad: p.duracionUnidad,
          beneficios: p.beneficios,
          renovable: p.renovable,
          precioPublicoUsd: p.precioUsd.toFixed(2),
          precioUsd: precio.toFixed(2),
          precioVes: tasaVes ? redondear(precio.mul(tasaVes), 'VES').toFixed(2) : null,
          ...(agotados.has(p.id) ? { agotado: true } : {}),
        };
      }),
    };
  }

  async misCompras(auth: ContextoAuth, filtro: ListarComprasEntrada) {
    const r = await revendedorPropio(auth, this.prisma);
    return this.listar(r.id, filtro);
  }

  /** Compras de un revendedor (para el equipo). */
  async compras(revendedorId: string, filtro: ListarComprasEntrada) {
    if (!(await this.prisma.revendedor.findUnique({ where: { id: revendedorId } }))) {
      throw Errores.noEncontrado('El revendedor');
    }
    return this.listar(revendedorId, filtro);
  }

  // ── Comprar ────────────────────────────────────────────────────────────────

  async comprar(
    auth: ContextoAuth,
    e: ComprarEntrada,
    cliente: InfoCliente,
  ): Promise<ResultadoCompra> {
    const propio = await revendedorPropio(auth, this.prisma);
    const previa = await this.buscarPorClave(this.prisma, propio.id, e);
    if (previa) return this.resultado(previa.id, true);
    let hecho: { id: string; repetida: boolean };
    try {
      hecho = await this.prisma.$transaction(async (tx) => {
        const r = await bloquearRevendedor(tx, propio.id);
        exigirOperativo(r);
        // Con la fila bloqueada, otra petición con la misma clave ya terminó o no empezó.
        const repetida = await this.buscarPorClave(tx, r.id, e);
        if (repetida) return { id: repetida.id, repetida: true };
        await this.exigirLimiteDiario(tx, r);
        const id =
          e.tipo === 'alta'
            ? await this.comprarAlta(tx, auth, r, e, cliente)
            : await this.comprarRenovacion(tx, auth, r, e, cliente);
        return { id, repetida: false };
      });
    } catch (error) {
      // Dos peticiones con la misma clave a la vez: la segunda devuelve la primera.
      if (!esUnicoDuplicado(error)) throw error;
      const ganadora = await this.buscarPorClave(this.prisma, propio.id, e);
      if (!ganadora) throw error;
      return this.resultado(ganadora.id, true);
    }
    return this.resultado(hecho.id, hecho.repetida);
  }

  /**
   * Renueva varios servicios de la cartera en una sola transacción: o se
   * renuevan todos o ninguno. Antes de cobrar comprueba que cada servicio sea
   * suyo y se pueda renovar, que el saldo alcance para el total y que el
   * límite diario admita todas las renovaciones; después cobra cada una con la
   * misma lógica que una renovación suelta. Repetir la clave no cobra otra vez.
   */
  async renovarLote(
    auth: ContextoAuth,
    e: RenovarLoteEntrada,
    cliente: InfoCliente,
  ): Promise<ResultadoRenovacionLote> {
    const propio = await revendedorPropio(auth, this.prisma);
    return this.loteDe(propio, auth, e, cliente);
  }

  /**
   * Tras confirmar una recarga que trae servicios para renovar, los renueva
   * con el saldo del revendedor (todos o ninguno) y deja anotado el resultado
   * en la recarga. Si no se puede (ya no se renuevan, no alcanza…), el saldo
   * queda acreditado y el revendedor renueva luego desde Renovaciones.
   */
  async renovarPorRecarga(auth: ContextoAuth | null, recargaId: string, cliente: InfoCliente) {
    const recarga = await this.prisma.recargaSaldo.findUnique({
      where: { id: recargaId },
      select: {
        estado: true,
        renovarIds: true,
        revendedorId: true,
        renovacionResultado: true,
        revendedor: { include: { usuario: true } },
      },
    });
    if (
      !recarga ||
      recarga.estado !== 'confirmada' ||
      recarga.renovarIds.length === 0 ||
      recarga.renovacionResultado !== null
    ) {
      return;
    }
    let resultado: string;
    let pagado = CERO;
    try {
      // Con el plazo del crédito vencido la deuda va primero; si no, primero se renueva.
      pagado = await this.prisma.$transaction(async (tx) => {
        const r = await bloquearRevendedor(tx, recarga.revendedorId);
        return (await creditoVencido(tx, r.id, new Date()))
          ? pagarCredito(tx, this.auditoria, r, auth?.usuario.id ?? null, cliente)
          : CERO;
      });
      // Sin quien lo pida (pago en línea confirmado solo), se renueva a nombre del revendedor.
      const actor = auth ?? {
        usuario: recarga.revendedor.usuario,
        sesion: null as unknown as Sesion,
        pendiente: null,
      };
      const hecho = await this.loteDe(
        recarga.revendedor,
        actor,
        { suscripcionIds: recarga.renovarIds, claveIdempotencia: `recarga-${recargaId}` },
        cliente,
      );
      const n = hecho.renovadas.length;
      resultado =
        n === 1
          ? `Se renovó 1 servicio (${usd(D(hecho.totalUsd))}).`
          : `Se renovaron ${n} servicios (${usd(D(hecho.totalUsd))}).`;
    } catch (error) {
      if (!(error instanceof ErrorApp)) throw error;
      const destino = pagado.gt(0)
        ? `La recarga pagó primero ${usd(pagado)} de tu crédito vencido.`
        : 'El saldo quedó acreditado.';
      resultado = `No se renovó: ${error.message} ${destino}`.slice(0, 500);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.recargaSaldo.update({
        where: { id: recargaId },
        data: { renovacionResultado: resultado },
      });
      // Lo que sobró después de renovar (o todo, si no se pudo) paga su crédito.
      const r = await bloquearRevendedor(tx, recarga.revendedorId);
      await pagarCredito(tx, this.auditoria, r, auth?.usuario.id ?? null, cliente);
    });
  }

  private async loteDe(
    propio: Revendedor,
    auth: ContextoAuth,
    e: RenovarLoteEntrada,
    cliente: InfoCliente,
  ): Promise<ResultadoRenovacionLote> {
    const pedidos = e.suscripcionIds.map((suscripcionId, i) => ({
      tipo: 'renovacion' as const,
      suscripcionId,
      claveIdempotencia: `${e.claveIdempotencia}-${i}`,
      ...(e.usarCredito ? { usarCredito: true } : {}),
    }));
    const previas = await this.lotePrevio(this.prisma, propio.id, pedidos);
    if (previas) return this.resultadoLote(propio.id, previas, true);
    let hecho: { ids: string[]; repetida: boolean };
    try {
      hecho = await this.prisma.$transaction(
        async (tx) => {
          const r = await bloquearRevendedor(tx, propio.id);
          exigirOperativo(r);
          const repetidas = await this.lotePrevio(tx, r.id, pedidos);
          if (repetidas) return { ids: repetidas, repetida: true };
          await this.validarLote(tx, r, e.suscripcionIds, e.usarCredito);
          const ids: string[] = [];
          for (const p of pedidos) ids.push(await this.comprarRenovacion(tx, auth, r, p, cliente));
          return { ids, repetida: false };
        },
        // Cada renovación escribe varias filas: un lote grande necesita más que los 5 s por defecto.
        { timeout: 60_000 },
      );
    } catch (error) {
      if (!esUnicoDuplicado(error)) throw error;
      const ganadoras = await this.lotePrevio(this.prisma, propio.id, pedidos);
      if (!ganadoras) throw error;
      return this.resultadoLote(propio.id, ganadoras, true);
    }
    return this.resultadoLote(propio.id, hecho.ids, hecho.repetida);
  }

  /** Comprueba todo el lote antes de cobrar la primera renovación. */
  private async validarLote(tx: Tx, r: Revendedor, ids: string[], conCredito = false) {
    const encontrados = new Map(
      (await serviciosRenovables(tx, r, this.cifrador, ids)).map((x) => [
        x.suscripcion.id,
        x.servicio,
      ]),
    );
    const ajenos = ids.filter((id) => !encontrados.has(id));
    if (ajenos.length > 0) {
      throw new ErrorApp(
        404,
        'NO_ENCONTRADO',
        ajenos.length === 1
          ? 'Uno de los servicios no está en tu cartera.'
          : `${ajenos.length} de los servicios no están en tu cartera.`,
        Object.fromEntries(ajenos.map((id) => [id, ['Este servicio no está en tu cartera.']])),
      );
    }
    const malos = ids.filter((id) => encontrados.get(id)!.precioUsd === null);
    if (malos.length > 0) {
      throw new ErrorApp(
        409,
        'NO_RENOVABLE',
        malos.length === 1
          ? 'Uno de los servicios no se puede renovar ahora. Quítalo e inténtalo de nuevo.'
          : `${malos.length} de los servicios no se pueden renovar ahora. Quítalos e inténtalo de nuevo.`,
        Object.fromEntries(
          malos.map((id) => [
            id,
            [encontrados.get(id)!.noRenovable ?? 'Este servicio no se puede renovar.'],
          ]),
        ),
      );
    }
    const total = ids.reduce((t, id) => t.add(encontrados.get(id)!.precioUsd!), CERO);
    if (r.saldoUsd.lt(total) && conCredito) {
      await exigirCredito(tx, r, total.sub(r.saldoUsd), new Date());
    } else if (r.saldoUsd.lt(total)) {
      throw new ErrorApp(
        409,
        'SALDO_INSUFICIENTE',
        `Tu saldo (${usd(r.saldoUsd)}) no alcanza para renovar ${ids.length === 1 ? 'este servicio' : `estos ${ids.length} servicios`} (${usd(total)}). Te faltan ${usd(total.sub(r.saldoUsd))}.`,
      );
    }
    if (r.limiteDiarioCompras !== null) {
      const hoy = await this.comprasDeHoy(tx, r.id);
      const quedan = Math.max(0, r.limiteDiarioCompras - hoy);
      if (ids.length > quedan) {
        throw new ErrorApp(
          409,
          'LIMITE_DIARIO',
          quedan === 0
            ? `Alcanzaste tu límite de ${r.limiteDiarioCompras} ${r.limiteDiarioCompras === 1 ? 'compra' : 'compras'} por día. Podrás renovar de nuevo mañana (hora de Venezuela).`
            : `Hoy solo te ${quedan === 1 ? 'queda 1 venta' : `quedan ${quedan} ventas`}: elige menos servicios o pide al equipo que amplíe tu límite.`,
        );
      }
    }
  }

  /**
   * Compras de un lote ya hecho con esa clave (en su orden), o null si no se
   * hizo. Si la clave se usó para otros servicios, se rechaza.
   */
  private async lotePrevio(
    tx: Tx | PrismaClient,
    revendedorId: string,
    pedidos: Extract<ComprarEntrada, { tipo: 'renovacion' }>[],
  ): Promise<string[] | null> {
    const primera = await this.buscarPorClave(tx, revendedorId, pedidos[0]!);
    if (!primera) return null;
    const ids = [primera.id];
    for (const p of pedidos.slice(1)) {
      const c = await this.buscarPorClave(tx, revendedorId, p);
      if (!c) {
        throw new ErrorApp(
          409,
          'CLAVE_REUTILIZADA',
          'Esta renovación ya se usó para otros servicios. Recarga la página e inténtalo de nuevo.',
        );
      }
      ids.push(c.id);
    }
    return ids;
  }

  private async resultadoLote(
    revendedorId: string,
    ids: string[],
    repetida: boolean,
  ): Promise<ResultadoRenovacionLote> {
    const [compras, r] = await Promise.all([
      this.prisma.compraRevendedor.findMany({
        where: { id: { in: ids } },
        include: INCLUIR_COMPRA,
      }),
      this.prisma.revendedor.findUniqueOrThrow({ where: { id: revendedorId } }),
    ]);
    const porId = new Map(compras.map((c) => [c.id, c]));
    const ordenadas = ids.map((id) => porId.get(id)!);
    return {
      saldoUsd: r.saldoUsd.toFixed(2),
      totalUsd: ordenadas.reduce((t, c) => t.add(c.precioUsd), CERO).toFixed(2),
      repetida,
      renovadas: ordenadas.map((c) => ({
        suscripcionId: c.suscripcionId,
        compra: compraPublica(c),
      })),
    };
  }

  private async comprarAlta(
    tx: Tx,
    auth: ContextoAuth,
    r: Revendedor,
    e: Extract<ComprarEntrada, { tipo: 'alta' }>,
    info: InfoCliente,
  ): Promise<string> {
    const plan = await this.planDelNivel(tx, r, e.planId);
    await exigirStock(tx, plan.id);
    const precio = plan.precio;
    const creditoId = await this.asegurarSaldo(tx, auth, r, precio, e.usarCredito);
    let titular: Cliente;
    if (e.clienteId) {
      const existente = await tx.cliente.findFirst({
        where: { id: e.clienteId, revendedorId: r.id },
      });
      if (!existente) throw Errores.noEncontrado('El cliente');
      if (existente.estado !== 'activo') {
        throw new ErrorApp(409, 'CLIENTE_ARCHIVADO', 'Ese cliente está archivado.');
      }
      titular = existente;
    } else {
      const nuevo = e.cliente!;
      // El correo se guarda como contacto y no como correo de acceso: así la
      // ficha no se enlaza con una cuenta de NV si esa persona se registra.
      titular = await tx.cliente.create({
        data: {
          nombre: nuevo.nombre,
          documento: nuevo.documento ?? null,
          pais: nuevo.pais,
          monedaPreferida: 'VES',
          origen: 'revendedor',
          revendedorId: r.id,
          creadoPorId: auth.usuario.id,
          contactos: {
            create: [
              ...(nuevo.correo ? [{ tipo: 'correo' as const, valor: nuevo.correo }] : []),
              ...(nuevo.whatsapp ? [{ tipo: 'whatsapp' as const, valor: nuevo.whatsapp }] : []),
            ],
          },
        },
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cliente.creado',
          entidad: 'cliente',
          entidadId: titular.id,
          despues: { nombre: titular.nombre, revendedorId: r.id, origen: 'revendedor' },
          cliente: info,
        },
        tx,
      );
    }
    const s = await tx.suscripcion.create({
      data: {
        clienteId: titular.id,
        planId: plan.id,
        moneda: 'USD',
        revendedorId: r.id,
        creadoPorId: auth.usuario.id,
      },
    });
    await tx.eventoSuscripcion.create({
      data: {
        suscripcionId: s.id,
        tipo: 'alta',
        actorId: auth.usuario.id,
        datos: { planId: plan.id, revendedorId: r.id },
      },
    });
    const compra = await tx.compraRevendedor.create({
      data: {
        revendedorId: r.id,
        planId: plan.id,
        clienteId: titular.id,
        suscripcionId: s.id,
        tipo: 'alta',
        precioUsd: precio,
        creditoId,
        claveIdempotencia: e.claveIdempotencia,
      },
    });
    await this.suscripciones.aplicarPeriodo(tx, s.id, 'alta', auth.usuario.id, {
      compraRevendedorId: compra.id,
    });
    await this.cobrar(tx, auth, r, compra, info);
    return compra.id;
  }

  private async comprarRenovacion(
    tx: Tx,
    auth: ContextoAuth,
    r: Revendedor,
    e: Extract<ComprarEntrada, { tipo: 'renovacion' }>,
    info: InfoCliente,
  ): Promise<string> {
    const visible = await tx.suscripcion.findFirst({
      where: { id: e.suscripcionId, cliente: { revendedorId: r.id } },
      select: { id: true },
    });
    if (!visible) throw Errores.noEncontrado('La suscripción');
    await tx.$queryRaw`SELECT id FROM suscripciones WHERE id = ${e.suscripcionId}::uuid FOR UPDATE`;
    const s = await tx.suscripcion.findUniqueOrThrow({
      where: { id: e.suscripcionId },
      include: { plan: true, facturas: { where: { estado: 'emitida' }, select: { id: true } } },
    });
    if (!['activa', 'en_gracia', 'suspendida', 'vencida'].includes(s.estado)) {
      throw new ErrorApp(
        409,
        'TRANSICION_NO_PERMITIDA',
        s.estado === 'pausada'
          ? 'La suscripción está pausada: pide al equipo que la reanude antes de renovarla.'
          : 'Solo se renuevan suscripciones activas, en gracia, suspendidas o vencidas.',
      );
    }
    if (s.cancelarAlVencer) {
      throw new ErrorApp(
        409,
        'TRANSICION_NO_PERMITIDA',
        'Tiene una cancelación programada: no se puede renovar.',
      );
    }
    if (s.facturas.length > 0) {
      throw new ErrorApp(
        409,
        'FACTURA_ABIERTA',
        'Esta suscripción tiene una factura de NV pendiente. Escribe a soporte.',
      );
    }
    if (!s.plan.renovable || !s.plan.activo) {
      throw new ErrorApp(
        409,
        'PLAN_NO_RENOVABLE',
        'Este plan ya no se puede renovar. Compra un alta de otro plan.',
      );
    }
    const plan = await this.planDelNivel(tx, r, s.planId);
    const creditoId = await this.asegurarSaldo(tx, auth, r, plan.precio, e.usarCredito);
    const compra = await tx.compraRevendedor.create({
      data: {
        revendedorId: r.id,
        planId: plan.id,
        clienteId: s.clienteId,
        suscripcionId: s.id,
        tipo: 'renovacion',
        precioUsd: plan.precio,
        creditoId,
        claveIdempotencia: e.claveIdempotencia,
      },
    });
    await this.suscripciones.aplicarPeriodo(tx, s.id, 'renovacion', auth.usuario.id, {
      compraRevendedorId: compra.id,
    });
    await this.cobrar(tx, auth, r, compra, info);
    return compra.id;
  }

  /** Débito en el libro mayor y auditoría de la compra. */
  private async cobrar(
    tx: Tx,
    auth: ContextoAuth,
    r: Revendedor,
    compra: CompraRevendedor,
    info: InfoCliente,
  ) {
    const { saldo } = await moverSaldo(tx, r, {
      tipo: 'compra',
      montoUsd: compra.precioUsd.neg(),
      compraId: compra.id,
      autorId: auth.usuario.id,
    });
    await this.auditoria.registrar(
      {
        actorId: auth.usuario.id,
        accion: 'compra_revendedor.realizada',
        entidad: 'compra_revendedor',
        entidadId: compra.id,
        despues: {
          tipo: compra.tipo,
          planId: compra.planId,
          clienteId: compra.clienteId,
          suscripcionId: compra.suscripcionId,
          precioUsd: compra.precioUsd.toFixed(2),
          saldoUsd: saldo.toFixed(2),
        },
        cliente: info,
      },
      tx,
    );
  }

  // ── Reembolso (administración) ─────────────────────────────────────────────

  /**
   * Devuelve el precio al saldo, marca la compra como reembolsada y cancela la
   * suscripción. Una compra se reembolsa una sola vez (también lo garantiza un
   * índice único del libro mayor).
   */
  async reembolsar(
    auth: ContextoAuth,
    id: string,
    motivo: string,
    info: InfoCliente,
  ): Promise<CompraPublica> {
    const inicial = await this.prisma.compraRevendedor.findUnique({ where: { id } });
    if (!inicial) throw Errores.noEncontrado('La compra');
    await this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, inicial.revendedorId);
      await tx.$queryRaw`SELECT id FROM compras_revendedor WHERE id = ${id}::uuid FOR UPDATE`;
      const compra = await tx.compraRevendedor.findUniqueOrThrow({ where: { id } });
      if (compra.estado !== 'completada') {
        throw new ErrorApp(409, 'COMPRA_YA_REEMBOLSADA', 'Esta compra ya se reembolsó.');
      }
      const ahora = new Date();
      await tx.compraRevendedor.update({
        where: { id },
        data: {
          estado: 'reembolsada',
          motivoReembolso: motivo,
          reembolsadaPorId: auth.usuario.id,
          reembolsadaEn: ahora,
        },
      });
      const { saldo } = await moverSaldo(tx, r, {
        tipo: 'reembolso',
        montoUsd: compra.precioUsd,
        compraId: id,
        motivo,
        autorId: auth.usuario.id,
      });
      await tx.$queryRaw`SELECT id FROM suscripciones WHERE id = ${compra.suscripcionId}::uuid FOR UPDATE`;
      const s = await tx.suscripcion.findUniqueOrThrow({ where: { id: compra.suscripcionId } });
      if (s.estado !== 'cancelada') {
        const detalle = `Reembolso de la compra al revendedor: ${motivo}`;
        await this.suscripciones.anularFacturasAbiertas(tx, s.id, detalle, auth.usuario.id);
        await tx.suscripcion.update({
          where: { id: s.id },
          data: { estado: 'cancelada', canceladaEn: ahora, cancelarAlVencer: false },
        });
        await tx.eventoSuscripcion.create({
          data: {
            suscripcionId: s.id,
            tipo: 'cancelacion',
            actorId: auth.usuario.id,
            motivo: detalle.slice(0, 500),
            datos: { compraRevendedorId: id, estadoAnterior: s.estado },
          },
        });
        await solicitarRevocacion(tx, s.id, detalle, ahora);
      }
      // Si debía, lo devuelto paga su crédito.
      await pagarCredito(tx, this.auditoria, r, auth.usuario.id, info);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'compra_revendedor.reembolsada',
          entidad: 'compra_revendedor',
          entidadId: id,
          antes: { estado: compra.estado, suscripcion: s.estado },
          despues: {
            estado: 'reembolsada',
            precioUsd: compra.precioUsd.toFixed(2),
            saldoUsd: saldo.toFixed(2),
            motivo,
          },
          cliente: info,
        },
        tx,
      );
    });
    return this.cargar(id);
  }

  // ── Interno ────────────────────────────────────────────────────────────────

  private async listar(
    revendedorId: string,
    filtro: ListarComprasEntrada,
  ): Promise<Pagina<CompraPublica>> {
    const where: Prisma.CompraRevendedorWhereInput = {
      revendedorId,
      ...(filtro.estado ? { estado: filtro.estado } : {}),
      ...(filtro.clienteId ? { clienteId: filtro.clienteId } : {}),
    };
    const [total, filas] = await Promise.all([
      this.prisma.compraRevendedor.count({ where }),
      this.prisma.compraRevendedor.findMany({
        where,
        include: INCLUIR_COMPRA,
        orderBy: [{ creadoEn: 'desc' }, { id: 'asc' }],
        skip: (filtro.pagina - 1) * filtro.porPagina,
        take: filtro.porPagina,
      }),
    ]);
    return {
      elementos: filas.map(compraPublica),
      total,
      pagina: filtro.pagina,
      porPagina: filtro.porPagina,
    };
  }

  private async cargar(id: string): Promise<CompraPublica> {
    return compraPublica(
      await this.prisma.compraRevendedor.findUniqueOrThrow({
        where: { id },
        include: INCLUIR_COMPRA,
      }),
    );
  }

  private async resultado(id: string, repetida: boolean): Promise<ResultadoCompra> {
    const compra = await this.prisma.compraRevendedor.findUniqueOrThrow({
      where: { id },
      include: {
        ...INCLUIR_COMPRA,
        revendedor: { select: { id: true, nombreComercial: true, saldoUsd: true } },
      },
    });
    return {
      compra: compraPublica(compra),
      saldoUsd: compra.revendedor.saldoUsd.toFixed(2),
      repetida,
    };
  }

  /**
   * Compra anterior con la misma clave. Si la clave se reutiliza para otra
   * cosa, se rechaza en lugar de devolver una compra distinta a la pedida.
   */
  private async buscarPorClave(
    tx: Tx | PrismaClient,
    revendedorId: string,
    e: ComprarEntrada,
  ): Promise<CompraRevendedor | null> {
    const c = await tx.compraRevendedor.findUnique({
      where: {
        revendedorId_claveIdempotencia: { revendedorId, claveIdempotencia: e.claveIdempotencia },
      },
    });
    if (!c) return null;
    const misma =
      c.tipo === e.tipo &&
      (e.tipo === 'alta' ? c.planId === e.planId : c.suscripcionId === e.suscripcionId);
    if (!misma) {
      throw new ErrorApp(
        409,
        'CLAVE_REUTILIZADA',
        'Esta compra ya se usó para otra operación. Recarga la página e inténtalo de nuevo.',
      );
    }
    return c;
  }

  private async exigirLimiteDiario(tx: Tx, r: Revendedor) {
    if (r.limiteDiarioCompras === null) return;
    const hoy = await this.comprasDeHoy(tx, r.id);
    if (hoy >= r.limiteDiarioCompras) {
      throw new ErrorApp(
        409,
        'LIMITE_DIARIO',
        `Alcanzaste tu límite de ${r.limiteDiarioCompras} ${r.limiteDiarioCompras === 1 ? 'compra' : 'compras'} por día. Podrás comprar de nuevo mañana (hora de Venezuela) o pide al equipo que lo amplíe.`,
      );
    }
  }

  private comprasDeHoy(tx: Tx | PrismaClient, revendedorId: string, ahora = new Date()) {
    return tx.compraRevendedor.count({
      where: { revendedorId, estado: 'completada', creadoEn: { gte: inicioDiaVenezuela(ahora) } },
    });
  }

  /** Plan revendible con el precio del nivel del revendedor. */
  private async planDelNivel(tx: Tx, r: Revendedor, planId: string) {
    const plan = await tx.plan.findFirst({
      where: { id: planId, ...planRevendible },
      include: {
        preciosMayoristas: r.nivelId ? { where: { nivelId: r.nivelId } } : { take: 0 },
      },
    });
    if (!plan) {
      throw new ErrorApp(
        409,
        'PLAN_NO_REVENDIBLE',
        'Ese plan no está disponible para revendedores.',
      );
    }
    const precio = plan.preciosMayoristas[0]?.precioUsd;
    if (!precio) {
      throw new ErrorApp(
        409,
        'SIN_PRECIO_MAYORISTA',
        'Ese plan todavía no tiene precio mayorista para tu nivel. Escribe al equipo de NV.',
      );
    }
    // Defensa adicional: la tabla de precios ya impide quedar por debajo del costo.
    if (plan.costoUsd && precio.lt(plan.costoUsd)) {
      throw new ErrorApp(
        409,
        'SIN_PRECIO_MAYORISTA',
        'Ese plan no se puede vender ahora mismo. Escribe al equipo de NV.',
      );
    }
    return { id: plan.id, precio };
  }

  /**
   * El saldo alcanza, o lo que falta sale de su crédito si lo pidió. Devuelve el crédito
   * usado, para saber qué se cortaría si no lo paga.
   */
  private async asegurarSaldo(
    tx: Tx,
    auth: ContextoAuth,
    r: Revendedor,
    precio: Dec,
    conCredito = false,
  ): Promise<string | null> {
    if (r.saldoUsd.lt(precio) && conCredito) {
      return usarCredito(tx, r, precio.sub(r.saldoUsd), auth.usuario.id, new Date());
    }
    if (r.saldoUsd.lt(precio)) {
      throw new ErrorApp(
        409,
        'SALDO_INSUFICIENTE',
        `Tu saldo (${usd(r.saldoUsd)}) no alcanza para esta compra (${usd(precio)}). Recarga saldo e inténtalo de nuevo.`,
      );
    }
    return null;
  }
}
