import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  aceptarCreditoSchema,
  actualizarNivelRevendedorSchema,
  bloqueoCreditoSchema,
  actualizarRevendedorSchema,
  ajusteSaldoSchema,
  aprobarRevendedorSchema,
  asignarClientesSchema,
  buscarClientesLibresSchema,
  completarFichaRevendedorSchema,
  comprarSchema,
  confirmarRecargaSchema,
  listarCarteraSchema,
  listarComprasSchema,
  listarMovimientosSchema,
  listarRecargasSchema,
  listarRenovacionesSchema,
  listarRevendedoresSchema,
  listarVentasSchema,
  marcarCobradoSchema,
  monedaSchema,
  motivoRevendedorSchema,
  nivelRevendedorSchema,
  precioMayoristaSchema,
  rechazarRecargaSchema,
  reembolsarCompraSchema,
  renovarLoteSchema,
  reportarRecargaSchema,
  resumenVentasSchema,
  solicitudRevendedorSchema,
  uuidSchema,
  vincularResponsableSchema,
} from '@nv/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { enviarComprobante } from '../cobros/cobros.controller.js';
import {
  Auth,
  Cliente,
  type ContextoAuth,
  type InfoCliente,
  Publica,
  RequierePermiso,
} from '../comun/contexto.js';
import { DocConsulta, DocCuerpo } from '../comun/documentacion.js';
import { leerFormulario } from '../comun/formulario.js';
import { validar, ZodPipe } from '../comun/zod.pipe.js';
import type { PrismaClient } from '@nv/db';
import { PRISMA } from '../comun/tokens.js';
import { MetodosCobroService } from '../dinero/metodos-cobro.service.js';
import { CortesService } from '../suscripciones/cortes.service.js';
import { revendedorPropio } from './libro-mayor.js';
import { ComprasService } from './compras.service.js';
import { CreditoService } from './credito.service.js';
import { NivelesService } from './niveles.service.js';
import { RevendedoresService } from './revendedores.service.js';
import { SaldoService } from './saldo.service.js';
import { VentasService } from './ventas.service.js';

const idValido = validar(uuidSchema);
const filtroMetodos = z.object({ moneda: monedaSchema.optional() });

// ── Solicitud (cliente) ──────────────────────────────────────────────────────

@ApiTags('Revendedores: solicitud')
@Controller('revendedor/solicitud')
export class SolicitudRevendedorController {
  constructor(@Inject(RevendedoresService) private readonly revendedores: RevendedoresService) {}

  /** La solicitud propia y su estado, o null si no ha solicitado. */
  @Get()
  @RequierePermiso('revendedor.solicitar')
  async obtener(@Auth() auth: ContextoAuth) {
    return { solicitud: await this.revendedores.miSolicitud(auth) };
  }

  @Post()
  @RequierePermiso('revendedor.solicitar')
  @DocCuerpo(solicitudRevendedorSchema)
  solicitar(
    @Auth() auth: ContextoAuth,
    @Body(validar(solicitudRevendedorSchema)) cuerpo: z.output<typeof solicitudRevendedorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.solicitar(auth, cuerpo, cliente);
  }
}

// ── Panel del revendedor ─────────────────────────────────────────────────────

/**
 * Panel del revendedor. Todo se limita a su propia ficha: un id de otro
 * revendedor responde 404.
 */
@ApiTags('Revendedores: panel')
@Controller('revendedor')
export class PanelRevendedorController {
  constructor(
    @Inject(ComprasService) private readonly compras: ComprasService,
    @Inject(SaldoService) private readonly saldo: SaldoService,
    @Inject(MetodosCobroService) private readonly metodos: MetodosCobroService,
    @Inject(VentasService) private readonly ventas: VentasService,
    @Inject(CortesService) private readonly cortes: CortesService,
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(CreditoService) private readonly credito: CreditoService,
  ) {}

  /**
   * Vencimientos y Cortes de su cartera, para cobrarles por mensaje. Sin datos
   * de la cuenta (eso se ve en «Accesos de clientes»).
   */
  @Get('cobros')
  @RequierePermiso('reventa.usar')
  async cobros(@Auth() auth: ContextoAuth) {
    const r = await revendedorPropio(auth, this.prisma);
    const lista = await this.cortes.vencimientosCortes(auth, new Date(), {
      revendedorId: r.id,
    });
    const sinLugar = <T extends { lugar: unknown }>(f: T) => ({ ...f, lugar: null });
    return {
      ...lista,
      vencimientos: lista.vencimientos.map(sinLugar),
      cortes: lista.cortes.map(sinLugar),
    };
  }

  /** Marca que le cobró a su cliente (copiando el mensaje o por WhatsApp o Telegram). */
  @Post('suscripciones/:id/cobrado')
  @RequierePermiso('reventa.usar')
  @HttpCode(200)
  @DocCuerpo(marcarCobradoSchema)
  async marcarCobrado(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(marcarCobradoSchema)) cuerpo: z.output<typeof marcarCobradoSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    const r = await revendedorPropio(auth, this.prisma);
    return this.cortes.marcarCobrado(auth, id, cuerpo.canal, cliente, new Date(), {
      revendedorId: r.id,
    });
  }

  @Get('resumen')
  @RequierePermiso('reventa.usar')
  resumen(@Auth() auth: ContextoAuth) {
    return this.compras.resumen(auth);
  }

  @Get('catalogo')
  @RequierePermiso('reventa.usar')
  catalogo(@Auth() auth: ContextoAuth) {
    return this.compras.catalogo(auth);
  }

  @Get('metodos-cobro')
  @RequierePermiso('reventa.usar')
  metodosCobro(@Query(validar(filtroMetodos)) filtro: z.output<typeof filtroMetodos>) {
    return this.metodos.listar({ ...filtro, soloActivos: true, tipo: 'manual' });
  }

  /** Saldo, recargas por estado y cifras de 30 días de la pantalla «Saldo y recargas». */
  @Get('saldo')
  @RequierePermiso('reventa.usar')
  saldoPropio(@Auth() auth: ContextoAuth) {
    return this.saldo.miSaldo(auth);
  }

  /** Su línea de crédito: lo que puede usar, lo que debe y hasta cuándo puede pagar. */
  @Get('credito')
  @RequierePermiso('reventa.usar')
  creditoPropio(@Auth() auth: ContextoAuth) {
    return this.credito.mio(auth);
  }

  /** Acepta las condiciones del crédito que acaba de leer. */
  @Post('credito/aceptar')
  @RequierePermiso('reventa.usar')
  @HttpCode(200)
  @DocCuerpo(aceptarCreditoSchema)
  aceptarCredito(
    @Auth() auth: ContextoAuth,
    @Body(validar(aceptarCreditoSchema)) cuerpo: z.output<typeof aceptarCreditoSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.credito.aceptar(auth, cuerpo, cliente);
  }

  @Get('recargas')
  @RequierePermiso('reventa.usar')
  @DocConsulta(listarRecargasSchema)
  recargas(
    @Auth() auth: ContextoAuth,
    @Query(validar(listarRecargasSchema)) filtro: z.output<typeof listarRecargasSchema>,
  ) {
    return this.saldo.misRecargas(auth, filtro);
  }

  /** Reporta un pago para recargar saldo (multipart: campos + archivo "comprobante"). */
  @Post('recargas')
  @RequierePermiso('reventa.usar')
  @ApiConsumes('multipart/form-data')
  async reportarRecarga(
    @Auth() auth: ContextoAuth,
    @Req() peticion: FastifyRequest,
    @Cliente() cliente: InfoCliente,
  ) {
    const { campos, archivo } = await leerFormulario(peticion, 'comprobante');
    const datos = new ZodPipe(reportarRecargaSchema).transform(campos);
    return this.saldo.reportarRecarga(auth, datos, archivo, cliente);
  }

  @Get('recargas/:id/comprobante')
  @RequierePermiso('reventa.usar')
  async comprobante(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Res() respuesta: FastifyReply,
  ) {
    enviarComprobante(respuesta, await this.saldo.comprobantePropio(auth, id));
  }

  @Get('movimientos')
  @RequierePermiso('reventa.usar')
  @DocConsulta(listarMovimientosSchema)
  movimientos(
    @Auth() auth: ContextoAuth,
    @Query(validar(listarMovimientosSchema)) filtro: z.output<typeof listarMovimientosSchema>,
  ) {
    return this.saldo.misMovimientos(auth, filtro);
  }

  /** Cartera con sus cifras, filtros y orden calculados en la API. */
  @Get('clientes')
  @RequierePermiso('reventa.usar')
  @DocConsulta(listarCarteraSchema)
  cartera(
    @Auth() auth: ContextoAuth,
    @Query(validar(listarCarteraSchema)) filtro: z.output<typeof listarCarteraSchema>,
  ) {
    return this.ventas.cartera(auth, filtro);
  }

  /** Ficha del cliente: contacto, cifras, servicios con su renovación e historial. */
  @Get('clientes/:id')
  @RequierePermiso('reventa.usar')
  cliente(@Auth() auth: ContextoAuth, @Param('id', idValido) id: string) {
    return this.ventas.cliente(auth, id);
  }

  /** Serie diaria, totales y planes más vendidos de hoy, 7 o 30 días. */
  @Get('ventas/resumen')
  @RequierePermiso('reventa.usar')
  @DocConsulta(resumenVentasSchema)
  resumenVentas(
    @Auth() auth: ContextoAuth,
    @Query(validar(resumenVentasSchema)) filtro: z.output<typeof resumenVentasSchema>,
  ) {
    return this.ventas.resumen(auth, filtro.periodo);
  }

  /** Ventas del periodo por tipo, con lo pagado, el precio al público y la ganancia estimada. */
  @Get('ventas')
  @RequierePermiso('reventa.usar')
  @DocConsulta(listarVentasSchema)
  listarVentas(
    @Auth() auth: ContextoAuth,
    @Query(validar(listarVentasSchema)) filtro: z.output<typeof listarVentasSchema>,
  ) {
    return this.ventas.listar(auth, filtro);
  }

  /** Servicios de la cartera que se pueden renovar, con el precio del nivel. */
  @Get('renovaciones')
  @RequierePermiso('reventa.usar')
  @DocConsulta(listarRenovacionesSchema)
  renovaciones(
    @Auth() auth: ContextoAuth,
    @Query(validar(listarRenovacionesSchema)) filtro: z.output<typeof listarRenovacionesSchema>,
  ) {
    return this.ventas.renovaciones(auth, filtro);
  }

  /** Renueva varios servicios con saldo: todos o ninguno. Repetir la clave no vuelve a cobrar. */
  @Post('renovaciones/lote')
  @RequierePermiso('reventa.usar')
  @HttpCode(200)
  @DocCuerpo(renovarLoteSchema)
  renovarLote(
    @Auth() auth: ContextoAuth,
    @Body(validar(renovarLoteSchema)) cuerpo: z.output<typeof renovarLoteSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.compras.renovarLote(auth, cuerpo, cliente);
  }

  @Get('compras')
  @RequierePermiso('reventa.usar')
  @DocConsulta(listarComprasSchema)
  misCompras(
    @Auth() auth: ContextoAuth,
    @Query(validar(listarComprasSchema)) filtro: z.output<typeof listarComprasSchema>,
  ) {
    return this.compras.misCompras(auth, filtro);
  }

  /** Compra un alta o una renovación con saldo. Repetir la misma clave no vuelve a cobrar. */
  @Post('compras')
  @RequierePermiso('reventa.usar')
  @DocCuerpo(comprarSchema)
  comprar(
    @Auth() auth: ContextoAuth,
    @Body(validar(comprarSchema)) cuerpo: z.output<typeof comprarSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.compras.comprar(auth, cuerpo, cliente);
  }
}

// ── Público ──────────────────────────────────────────────────────────────────

@ApiTags('Revendedores: público')
@Controller('sitio/publico/revendedores')
export class GananciasRevendedorController {
  constructor(@Inject(NivelesService) private readonly niveles: NivelesService) {}

  /** Lo que gana un revendedor en cada nivel (precio al público menos el mayorista). */
  @Get('ganancias')
  @Publica()
  ganancias() {
    return this.niveles.ganancias();
  }
}

// ── Administración ───────────────────────────────────────────────────────────

@ApiTags('Revendedores: administración')
@Controller('revendedores')
export class RevendedoresController {
  constructor(
    @Inject(RevendedoresService) private readonly revendedores: RevendedoresService,
    @Inject(NivelesService) private readonly niveles: NivelesService,
    @Inject(SaldoService) private readonly saldo: SaldoService,
    @Inject(ComprasService) private readonly compras: ComprasService,
    @Inject(CreditoService) private readonly credito: CreditoService,
  ) {}

  @Get()
  @RequierePermiso('revendedores.ver')
  @DocConsulta(listarRevendedoresSchema)
  listar(
    @Query(validar(listarRevendedoresSchema)) filtro: z.output<typeof listarRevendedoresSchema>,
  ) {
    return this.revendedores.listar(filtro);
  }

  @Get('resumen')
  @RequierePermiso('revendedores.ver')
  resumen() {
    return this.revendedores.resumenPrograma();
  }

  // Niveles y precios mayoristas

  @Get('niveles')
  @RequierePermiso('revendedores.ver')
  listarNiveles() {
    return this.niveles.listar();
  }

  @Post('niveles')
  @RequierePermiso('revendedores.gestionar')
  @DocCuerpo(nivelRevendedorSchema)
  crearNivel(
    @Auth() auth: ContextoAuth,
    @Body(validar(nivelRevendedorSchema)) cuerpo: z.output<typeof nivelRevendedorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.niveles.crear(auth, cuerpo, cliente);
  }

  @Patch('niveles/:id')
  @RequierePermiso('revendedores.gestionar')
  @DocCuerpo(actualizarNivelRevendedorSchema)
  actualizarNivel(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(actualizarNivelRevendedorSchema))
    cuerpo: z.output<typeof actualizarNivelRevendedorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.niveles.actualizar(auth, id, cuerpo, cliente);
  }

  @Get('precios')
  @RequierePermiso('revendedores.ver')
  precios() {
    return this.niveles.tabla();
  }

  @Put('precios')
  @RequierePermiso('revendedores.gestionar')
  @DocCuerpo(precioMayoristaSchema)
  fijarPrecio(
    @Auth() auth: ContextoAuth,
    @Body(validar(precioMayoristaSchema)) cuerpo: z.output<typeof precioMayoristaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.niveles.fijarPrecio(auth, cuerpo, cliente);
  }

  // Compras

  @Post('compras/:id/reembolsar')
  @RequierePermiso('revendedores.gestionar')
  @HttpCode(200)
  @DocCuerpo(reembolsarCompraSchema)
  reembolsar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(reembolsarCompraSchema)) cuerpo: z.output<typeof reembolsarCompraSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.compras.reembolsar(auth, id, cuerpo.motivo, cliente);
  }

  @Get(':id/credito')
  @RequierePermiso('revendedores.ver')
  verCredito(@Param('id', idValido) id: string) {
    return this.credito.ver(id);
  }

  /** Quita o devuelve a un revendedor la posibilidad de usar crédito. */
  @Put(':id/credito/bloqueo')
  @RequierePermiso('revendedores.gestionar')
  @DocCuerpo(bloqueoCreditoSchema)
  bloquearCredito(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(bloqueoCreditoSchema)) cuerpo: z.output<typeof bloqueoCreditoSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.credito.bloquear(auth, id, cuerpo, cliente);
  }

  @Get('responsables-gestor')
  @RequierePermiso('revendedores.ver')
  responsablesGestor() {
    return this.revendedores.responsablesGestor();
  }

  @Get('sin-ficha')
  @RequierePermiso('revendedores.ver')
  sinFicha() {
    return this.revendedores.sinFicha();
  }

  @Post('sin-ficha/:usuarioId/completar')
  @RequierePermiso('revendedores.gestionar')
  @DocCuerpo(completarFichaRevendedorSchema)
  completarFicha(
    @Auth() auth: ContextoAuth,
    @Param('usuarioId', idValido) usuarioId: string,
    @Body(validar(completarFichaRevendedorSchema))
    cuerpo: z.output<typeof completarFichaRevendedorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.completarFicha(auth, usuarioId, cuerpo, cliente);
  }

  // Un revendedor

  @Post(':id/vincular-responsable')
  @RequierePermiso('revendedores.gestionar')
  @HttpCode(200)
  @DocCuerpo(vincularResponsableSchema)
  vincularResponsable(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(vincularResponsableSchema)) cuerpo: z.output<typeof vincularResponsableSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.vincularResponsable(auth, id, cuerpo, cliente);
  }

  /** Buscar a mano clientes sin revendedor (los que no se pudieron pasar por su responsable). */
  @Get(':id/clientes-libres')
  @RequierePermiso('revendedores.gestionar')
  @DocConsulta(buscarClientesLibresSchema)
  clientesLibres(
    @Param('id', idValido) id: string,
    @Query(validar(buscarClientesLibresSchema)) filtro: z.output<typeof buscarClientesLibresSchema>,
  ) {
    return this.revendedores.buscarClientesLibres(id, filtro.q);
  }

  /** Pasa a su cartera los clientes elegidos a mano. */
  @Post(':id/asignar-clientes')
  @RequierePermiso('revendedores.gestionar')
  @HttpCode(200)
  @DocCuerpo(asignarClientesSchema)
  asignarClientes(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(asignarClientesSchema)) cuerpo: z.output<typeof asignarClientesSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.asignarClientes(auth, id, cuerpo, cliente);
  }

  /** Pasa a su cartera los servicios que tenía como cliente antes de ser revendedor. */
  @Post(':id/servicios-de-cliente')
  @RequierePermiso('revendedores.gestionar')
  @HttpCode(200)
  pasarServiciosDeCliente(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.pasarServiciosDeCliente(auth, id, cliente);
  }

  @Get(':id/clientes')
  @RequierePermiso('revendedores.ver')
  clientes(@Param('id', idValido) id: string) {
    return this.revendedores.clientes(id);
  }

  @Get(':id')
  @RequierePermiso('revendedores.ver')
  obtener(@Param('id', idValido) id: string) {
    return this.revendedores.obtener(id);
  }

  @Patch(':id')
  @RequierePermiso('revendedores.gestionar')
  @DocCuerpo(actualizarRevendedorSchema)
  actualizar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(actualizarRevendedorSchema))
    cuerpo: z.output<typeof actualizarRevendedorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.actualizar(auth, id, cuerpo, cliente);
  }

  @Post(':id/aprobar')
  @RequierePermiso('revendedores.gestionar')
  @HttpCode(200)
  @DocCuerpo(aprobarRevendedorSchema)
  aprobar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(aprobarRevendedorSchema)) cuerpo: z.output<typeof aprobarRevendedorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.aprobar(auth, id, cuerpo, cliente);
  }

  @Post(':id/rechazar')
  @RequierePermiso('revendedores.gestionar')
  @HttpCode(200)
  @DocCuerpo(motivoRevendedorSchema)
  rechazar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(motivoRevendedorSchema)) cuerpo: z.output<typeof motivoRevendedorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.rechazar(auth, id, cuerpo.motivo, cliente);
  }

  @Post(':id/suspender')
  @RequierePermiso('revendedores.gestionar')
  @HttpCode(200)
  @DocCuerpo(motivoRevendedorSchema)
  suspender(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(motivoRevendedorSchema)) cuerpo: z.output<typeof motivoRevendedorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.suspender(auth, id, cuerpo.motivo, cliente);
  }

  @Post(':id/reactivar')
  @RequierePermiso('revendedores.gestionar')
  @HttpCode(200)
  @DocCuerpo(motivoRevendedorSchema)
  reactivar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(motivoRevendedorSchema)) cuerpo: z.output<typeof motivoRevendedorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.revendedores.reactivar(auth, id, cuerpo.motivo, cliente);
  }

  @Get(':id/movimientos')
  @RequierePermiso('revendedores.ver')
  @DocConsulta(listarMovimientosSchema)
  movimientos(
    @Param('id', idValido) id: string,
    @Query(validar(listarMovimientosSchema)) filtro: z.output<typeof listarMovimientosSchema>,
  ) {
    return this.saldo.movimientos(id, filtro);
  }

  @Post(':id/ajustes')
  @RequierePermiso('revendedores.gestionar')
  @DocCuerpo(ajusteSaldoSchema)
  ajustar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(ajusteSaldoSchema)) cuerpo: z.output<typeof ajusteSaldoSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.saldo.ajustar(auth, id, cuerpo, cliente);
  }

  @Get(':id/compras')
  @RequierePermiso('revendedores.ver')
  @DocConsulta(listarComprasSchema)
  comprasDe(
    @Param('id', idValido) id: string,
    @Query(validar(listarComprasSchema)) filtro: z.output<typeof listarComprasSchema>,
  ) {
    return this.compras.compras(id, filtro);
  }

  @Get(':id/recargas')
  @RequierePermiso('revendedores.ver')
  @DocConsulta(listarRecargasSchema)
  recargasDe(
    @Param('id', idValido) id: string,
    @Query(validar(listarRecargasSchema)) filtro: z.output<typeof listarRecargasSchema>,
  ) {
    return this.saldo.listarRecargas({ ...filtro, revendedorId: id });
  }
}

// ── Conciliación de recargas (quien concilia pagos) ──────────────────────────

@ApiTags('Revendedores: recargas')
@Controller('recargas-saldo')
export class RecargasController {
  constructor(
    @Inject(SaldoService) private readonly saldo: SaldoService,
    @Inject(ComprasService) private readonly compras: ComprasService,
  ) {}

  @Get()
  @RequierePermiso('pagos.gestionar')
  @DocConsulta(listarRecargasSchema)
  listar(@Query(validar(listarRecargasSchema)) filtro: z.output<typeof listarRecargasSchema>) {
    return this.saldo.listarRecargas(filtro);
  }

  @Get(':id/comprobante')
  @RequierePermiso('pagos.gestionar')
  async comprobante(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
    @Res() respuesta: FastifyReply,
  ) {
    enviarComprobante(respuesta, await this.saldo.comprobante(auth, id, cliente));
  }

  @Post(':id/confirmar')
  @RequierePermiso('pagos.gestionar')
  @HttpCode(200)
  @DocCuerpo(confirmarRecargaSchema)
  async confirmar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(confirmarRecargaSchema)) cuerpo: z.output<typeof confirmarRecargaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    const recarga = await this.saldo.confirmarRecarga(auth, id, cuerpo, cliente);
    if (!recarga.renovar) return recarga;
    // Si traía servicios para renovar, se renuevan ya con el saldo acreditado.
    await this.compras.renovarPorRecarga(auth, id, cliente);
    return this.saldo.verRecarga(id);
  }

  @Post(':id/rechazar')
  @RequierePermiso('pagos.gestionar')
  @HttpCode(200)
  @DocCuerpo(rechazarRecargaSchema)
  rechazar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(rechazarRecargaSchema)) cuerpo: z.output<typeof rechazarRecargaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.saldo.rechazarRecarga(auth, id, cuerpo.motivo, cliente);
  }
}
