import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  cancelarSuscripcionSchema,
  cortarSuscripcionSchema,
  marcarCobradoSchema,
  renovarPagadaSchema,
  crearSuscripcionSchema,
  listarSuscripcionesSchema,
  cambiarVencimientoSchema,
  motivoSchema,
  renovarSchema,
  uuidSchema,
} from '@nv/shared';
import type { z } from 'zod';
import {
  Auth,
  Cliente,
  type ContextoAuth,
  type InfoCliente,
  RequierePermiso,
} from '../comun/contexto.js';
import { DocConsulta, DocCuerpo } from '../comun/documentacion.js';
import { validar } from '../comun/zod.pipe.js';
import { RenovacionPagadaService } from './renovacion-pagada.service.js';
import { SuscripcionesService } from './suscripciones.service.js';
import { ContratacionService } from './contratacion.service.js';
import { CortesService } from './cortes.service.js';

const idValido = validar(uuidSchema);
const SIN_CACHE = 'private, no-store, max-age=0';

@ApiTags('Suscripciones')
@Controller('suscripciones')
export class SuscripcionesController {
  constructor(
    @Inject(SuscripcionesService) private readonly suscripciones: SuscripcionesService,
    @Inject(ContratacionService) private readonly contratacion: ContratacionService,
    @Inject(CortesService) private readonly cortes: CortesService,
    @Inject(RenovacionPagadaService) private readonly renovacionPagada: RenovacionPagadaService,
  ) {}

  @Get()
  @RequierePermiso('suscripciones.ver')
  @DocConsulta(listarSuscripcionesSchema)
  listar(
    @Auth() auth: ContextoAuth,
    @Query(validar(listarSuscripcionesSchema)) filtro: z.output<typeof listarSuscripcionesSchema>,
  ) {
    return this.suscripciones.listar(auth, filtro);
  }

  @Post()
  @RequierePermiso('suscripciones.crear')
  @DocCuerpo(crearSuscripcionSchema)
  crear(
    @Auth() auth: ContextoAuth,
    @Body(validar(crearSuscripcionSchema)) cuerpo: z.output<typeof crearSuscripcionSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.contratacion.crear(auth, cuerpo, cliente);
  }

  @Post('cotizar')
  @RequierePermiso('suscripciones.crear')
  @HttpCode(200)
  @DocCuerpo(crearSuscripcionSchema)
  cotizar(
    @Auth() auth: ContextoAuth,
    @Body(validar(crearSuscripcionSchema)) cuerpo: z.output<typeof crearSuscripcionSchema>,
  ) {
    return this.contratacion.cotizar(auth, cuerpo);
  }

  @Get('vencimientos')
  @RequierePermiso('suscripciones.ver')
  vencimientos(@Auth() auth: ContextoAuth) {
    return this.cortes.vencimientos(auth);
  }

  /** Cobros → Vencimientos (hoy y mañana) y Cortes (vencidos que ocupan un lugar). */
  @Get('vencimientos-cortes')
  @RequierePermiso('suscripciones.ver')
  vencimientosCortes(@Auth() auth: ContextoAuth) {
    return this.cortes.vencimientosCortes(auth);
  }

  /**
   * «Renovar» desde Vencimientos y Cortes: por meses o hasta una fecha, con la
   * factura pagada en el mismo paso (método de cobro manual).
   */
  @Post(':id/renovar-pagada')
  @RequierePermiso('pagos.gestionar')
  @HttpCode(200)
  @DocCuerpo(renovarPagadaSchema)
  renovarPagada(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(renovarPagadaSchema)) cuerpo: z.output<typeof renovarPagadaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.renovacionPagada.renovar(auth, id, cuerpo, cliente);
  }

  /** Marca que se le cobró a mano por WhatsApp o Telegram (se puede volver a cobrar). */
  @Post(':id/cobrado')
  @RequierePermiso('suscripciones.ver')
  @HttpCode(200)
  @DocCuerpo(marcarCobradoSchema)
  marcarCobrado(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(marcarCobradoSchema)) cuerpo: z.output<typeof marcarCobradoSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cortes.marcarCobrado(auth, id, cuerpo.canal, cliente);
  }

  /** Cortar a quien no renovó: libera su perfil o cupo (clave y PIN nuevos opcionales). */
  @Post(':id/cortar')
  @RequierePermiso('cuentas.gestionar')
  @HttpCode(200)
  @DocCuerpo(cortarSuscripcionSchema)
  cortar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(cortarSuscripcionSchema)) cuerpo: z.output<typeof cortarSuscripcionSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cortes.cortar(auth, id, cuerpo, cliente);
  }

  /**
   * Eliminar a un cliente de su lugar (como «Eliminar» del Gestor): libera el
   * perfil o cupo, borra el correo del miembro de un plan familiar y cancela la
   * suscripción. Cortar, en cambio, conserva el correo del miembro.
   */
  @Post(':id/eliminar-del-lugar')
  @RequierePermiso('cuentas.gestionar')
  @HttpCode(200)
  @DocCuerpo(cortarSuscripcionSchema)
  eliminarDelLugar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(cortarSuscripcionSchema)) cuerpo: z.output<typeof cortarSuscripcionSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cortes.eliminarDelLugar(auth, id, cuerpo, cliente);
  }

  /** Cuánto devolver si se cancela hoy (proporcional a los días que le quedan). */
  @Get(':id/devolucion')
  @RequierePermiso('suscripciones.ver')
  devolucion(@Auth() auth: ContextoAuth, @Param('id', idValido) id: string) {
    return this.suscripciones.devolucion(auth, id);
  }

  @Get(':id')
  @RequierePermiso('suscripciones.ver')
  obtener(@Auth() auth: ContextoAuth, @Param('id', idValido) id: string) {
    return this.suscripciones.obtener(auth, id);
  }

  /** Datos de la compra con la contraseña de la cuenta del cliente. Auditado y con límite. */
  @Post(':id/revelar-datos')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.revelar')
  @HttpCode(200)
  revelarDatos(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.suscripciones.revelarDatos(auth, id, cliente);
  }

  @Post(':id/renovar')
  @RequierePermiso('suscripciones.crear')
  @HttpCode(200)
  @DocCuerpo(renovarSchema)
  renovar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(renovarSchema)) cuerpo: z.output<typeof renovarSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.contratacion.renovar(auth, id, cuerpo, cliente);
  }

  @Post(':id/pausar')
  @RequierePermiso('suscripciones.gestionar')
  @HttpCode(200)
  @DocCuerpo(motivoSchema)
  pausar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(motivoSchema)) cuerpo: z.output<typeof motivoSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.suscripciones.pausar(auth, id, cuerpo.motivo, cliente);
  }

  @Post(':id/cambiar-vencimiento')
  @RequierePermiso('suscripciones.vencimiento')
  @HttpCode(200)
  @DocCuerpo(cambiarVencimientoSchema)
  cambiarVencimiento(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(cambiarVencimientoSchema)) cuerpo: z.output<typeof cambiarVencimientoSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.suscripciones.cambiarVencimiento(auth, id, cuerpo, cliente);
  }

  @Post(':id/reanudar')
  @RequierePermiso('suscripciones.gestionar')
  @HttpCode(200)
  reanudar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.suscripciones.reanudar(auth, id, cliente);
  }

  @Post(':id/cancelar')
  @RequierePermiso('suscripciones.gestionar')
  @HttpCode(200)
  @DocCuerpo(cancelarSuscripcionSchema)
  cancelar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(cancelarSuscripcionSchema)) cuerpo: z.output<typeof cancelarSuscripcionSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.suscripciones.cancelar(auth, id, cuerpo, cliente);
  }

  @Post(':id/revertir-cancelacion')
  @RequierePermiso('suscripciones.gestionar')
  @HttpCode(200)
  revertir(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.suscripciones.revertirCancelacion(auth, id, cliente);
  }
}
