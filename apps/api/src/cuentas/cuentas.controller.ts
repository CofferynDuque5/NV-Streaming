import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  altaPerfilSchema,
  asignarPerfilSchema,
  avisarCuentaSchema,
  liberarPerfilSchema,
  marcarAptosSchema,
  moverPerfilSchema,
  ordenarPerfilesSchema,
  pasarAIndividualesSchema,
  reponerPerfilSchema,
  reporteCaidasSchema,
  buscarAsignablesSchema,
  crearCuentaSchema,
  editarCuentaSchema,
  editarPerfilSchema,
  importarCuentasSchema,
  cambiarPlataformaLoteSchema,
  importarGestorSchema,
  listarCuentasSchema,
  revisarImportacionSchema,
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
import { AltaPerfilService } from './alta-perfil.service.js';
import { CuentasService } from './cuentas.service.js';
import { AsignacionPerfilesService } from './asignacion-perfiles.service.js';
import { ReposicionPerfilesService } from './reposicion-perfiles.service.js';
import { ImportarCuentasService } from './importar-cuentas.service.js';
import { ImportarGestorService } from './importar-gestor.service.js';
import { ReporteCaidasService } from './reporte-caidas.service.js';
import { InventarioCuentasService } from './inventario-cuentas.service.js';
import { PerfilesClienteService } from './perfiles-cliente.service.js';

const idValido = validar(uuidSchema);

/** Las respuestas con credenciales no se guardan en ninguna caché. */
const SIN_CACHE = 'private, no-store, max-age=0';

@ApiTags('Cuentas de servicio')
@Controller('cuentas')
export class CuentasController {
  constructor(
    @Inject(CuentasService) private readonly cuentas: CuentasService,
    @Inject(AsignacionPerfilesService) private readonly asignacion: AsignacionPerfilesService,
    @Inject(ReposicionPerfilesService) private readonly reposicion: ReposicionPerfilesService,
    @Inject(PerfilesClienteService) private readonly perfiles: PerfilesClienteService,
    @Inject(InventarioCuentasService) private readonly inventario: InventarioCuentasService,
    @Inject(ReporteCaidasService) private readonly caidas: ReporteCaidasService,
    @Inject(AltaPerfilService) private readonly altas: AltaPerfilService,
  ) {}

  /** Solo los totales de cada plataforma, para las tarjetas (rápido). */
  @Get('inventario/resumen')
  @RequierePermiso('cuentas.ver')
  verResumenInventario() {
    return this.inventario.resumen();
  }

  /** Todas las cuentas con sus perfiles y quién los usa (sin secretos). */
  @Get('inventario')
  @RequierePermiso('cuentas.ver')
  verInventario(@Query('retiradas') retiradas?: string) {
    return this.inventario.ver(retiradas === 'true');
  }

  /**
   * Entrega web: por servicio, qué perfil o cuenta se entregaría si alguien
   * compra ahora, los que siguen y lo libre que falta revisar (sin secretos).
   */
  @Get('entrega-web')
  @RequierePermiso('cuentas.ver')
  @Header('Cache-Control', SIN_CACHE)
  entregaWeb(@Auth() auth: ContextoAuth, @Cliente() cliente: InfoCliente) {
    return this.asignacion.entregaWeb(auth, cliente);
  }

  /** Marca o desmarca lugares libres como aptos para la entrega web (revisión manual). */
  @Post('entrega-web/aptos')
  @RequierePermiso('cuentas.gestionar')
  @HttpCode(200)
  @DocCuerpo(marcarAptosSchema)
  marcarAptos(
    @Auth() auth: ContextoAuth,
    @Body(validar(marcarAptosSchema)) cuerpo: z.output<typeof marcarAptosSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.asignacion.marcarAptos(auth, cuerpo, cliente);
  }

  /** Una plataforma con sus cuentas completas e individuales, como en el Gestor. */
  @Get('plataforma/:servicioId')
  @RequierePermiso('cuentas.ver')
  verPlataforma(
    @Auth() auth: ContextoAuth,
    @Param('servicioId', idValido) servicioId: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cuentas.plataforma(auth, servicioId, cliente);
  }

  /** Cuentas sin credenciales: el correo va como pista. */
  @Get()
  @RequierePermiso('cuentas.ver')
  @DocConsulta(listarCuentasSchema)
  listar(@Query(validar(listarCuentasSchema)) q: z.output<typeof listarCuentasSchema>) {
    return this.cuentas.listar(q);
  }

  /** Caídas de los últimos N días, con cuánto tardaron en volver, por plataforma y proveedor. */
  @Get('reporte-caidas')
  @RequierePermiso('cuentas.ver')
  @DocConsulta(reporteCaidasSchema)
  reporteCaidas(@Query(validar(reporteCaidasSchema)) q: z.output<typeof reporteCaidasSchema>) {
    return this.caidas.ver(q.dias);
  }

  @Get('reposicion')
  @RequierePermiso('cuentas.ver')
  porReponer() {
    return this.reposicion.porReponer();
  }

  @Post('reposicion/:perfilId')
  @RequierePermiso('cuentas.gestionar')
  @HttpCode(200)
  @DocCuerpo(reponerPerfilSchema)
  reponer(
    @Auth() auth: ContextoAuth,
    @Param('perfilId', idValido) perfilId: string,
    @Body(validar(reponerPerfilSchema)) cuerpo: z.output<typeof reponerPerfilSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.reposicion.reponer(auth, perfilId, cuerpo, cliente);
  }

  @Get(':id')
  @RequierePermiso('cuentas.ver')
  ver(@Param('id', idValido) id: string) {
    return this.cuentas.ver(id);
  }

  @Post()
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(crearCuentaSchema)
  crear(
    @Auth() auth: ContextoAuth,
    @Body(validar(crearCuentaSchema)) cuerpo: z.output<typeof crearCuentaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cuentas.crear(auth, cuerpo, cliente);
  }

  @Patch(':id')
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(editarCuentaSchema)
  editar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(editarCuentaSchema)) cuerpo: z.output<typeof editarCuentaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cuentas.editar(auth, id, cuerpo, cliente);
  }

  /** Descifra correo, clave y PIN. Queda en la auditoría y tiene límite por hora. */
  @Post(':id/individuales')
  @RequierePermiso('cuentas.gestionar')
  @HttpCode(200)
  @DocCuerpo(pasarAIndividualesSchema)
  pasarAIndividuales(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(pasarAIndividualesSchema)) cuerpo: z.output<typeof pasarAIndividualesSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cuentas.pasarAIndividuales(auth, id, cuerpo.perfiles, cliente);
  }

  @Post(':id/revelar')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.revelar')
  revelar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cuentas.revelar(auth, id, cliente);
  }

  @Get(':id/suscripciones-asignables')
  @RequierePermiso('cuentas.gestionar')
  @DocConsulta(buscarAsignablesSchema)
  asignables(
    @Param('id', idValido) id: string,
    @Query(validar(buscarAsignablesSchema)) q: z.output<typeof buscarAsignablesSchema>,
  ) {
    return this.asignacion.asignables(id, q.busqueda);
  }

  @Patch(':id/perfiles/:perfilId')
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(editarPerfilSchema)
  editarPerfil(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Param('perfilId', idValido) perfilId: string,
    @Body(validar(editarPerfilSchema)) cuerpo: z.output<typeof editarPerfilSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cuentas.editarPerfil(auth, id, perfilId, cuerpo, cliente);
  }

  @Post(':id/perfiles/:perfilId/asignar')
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(asignarPerfilSchema)
  asignar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Param('perfilId', idValido) perfilId: string,
    @Body(validar(asignarPerfilSchema)) cuerpo: z.output<typeof asignarPerfilSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.asignacion.asignar(auth, id, perfilId, cuerpo.suscripcionId, cliente);
  }

  /** Alta en 3 pasos desde un perfil libre (como en el Gestor). */
  @Post(':id/perfiles/:perfilId/alta')
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(altaPerfilSchema)
  alta(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Param('perfilId', idValido) perfilId: string,
    @Body(validar(altaPerfilSchema)) cuerpo: z.output<typeof altaPerfilSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.altas.alta(auth, id, perfilId, cuerpo, cliente);
  }

  /**
   * Vender la cuenta completa (todos sus perfiles libres) a un solo cliente,
   * como la opción «Cuenta completa» del Gestor.
   */
  @Post(':id/alta-completa')
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(altaPerfilSchema)
  altaCompleta(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(altaPerfilSchema)) cuerpo: z.output<typeof altaPerfilSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.altas.altaCompleta(auth, id, cuerpo, cliente);
  }

  @Post(':id/perfiles/:perfilId/liberar')
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(liberarPerfilSchema)
  liberar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Param('perfilId', idValido) perfilId: string,
    @Body(validar(liberarPerfilSchema)) cuerpo: z.output<typeof liberarPerfilSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.asignacion.liberar(auth, id, perfilId, cuerpo, cliente);
  }

  /** Cambia el orden (número) de los perfiles, con sus clientes y PIN. */
  @Post(':id/perfiles/orden')
  @RequierePermiso('cuentas.gestionar')
  @HttpCode(200)
  @DocCuerpo(ordenarPerfilesSchema)
  ordenar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(ordenarPerfilesSchema)) cuerpo: z.output<typeof ordenarPerfilesSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.cuentas.ordenarPerfiles(auth, id, cuerpo.perfilIds, cliente);
  }

  /** Lugares libres del mismo servicio adonde se puede mover al cliente del perfil. */
  @Get(':id/perfiles/:perfilId/destinos')
  @RequierePermiso('cuentas.gestionar')
  @Header('Cache-Control', SIN_CACHE)
  destinos(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Param('perfilId', idValido) perfilId: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.reposicion.destinos(auth, id, perfilId, cliente);
  }

  @Post(':id/perfiles/:perfilId/mover')
  @RequierePermiso('cuentas.gestionar')
  @HttpCode(200)
  @DocCuerpo(moverPerfilSchema)
  mover(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Param('perfilId', idValido) perfilId: string,
    @Body(validar(moverPerfilSchema)) cuerpo: z.output<typeof moverPerfilSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.reposicion.mover(auth, id, perfilId, cuerpo, cliente);
  }

  /** Un mensaje por cliente con los datos de la cuenta, para avisar a mano. Cuenta como ver credenciales. */
  @Post(':id/avisos')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.revelar')
  @DocCuerpo(avisarCuentaSchema)
  avisos(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(avisarCuentaSchema)) cuerpo: z.output<typeof avisarCuentaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.perfiles.avisos(auth, id, cuerpo, cliente);
  }

  /** Arma el mensaje con los datos del perfil para enviarlo a mano. Cuenta como ver credenciales. */
  @Post(':id/perfiles/:perfilId/mensaje')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.revelar')
  mensaje(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Param('perfilId', idValido) perfilId: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.perfiles.mensaje(auth, id, perfilId, cliente);
  }
}

/** Perfiles de cuentas compartidas del cliente, en «Mis accesos». */
@ApiTags('Autoservicio del cliente')
@Controller('mi/perfiles')
export class MisPerfilesController {
  constructor(@Inject(PerfilesClienteService) private readonly perfiles: PerfilesClienteService) {}

  @Get()
  @RequierePermiso('autoservicio.usar')
  listar(@Auth() auth: ContextoAuth) {
    return this.perfiles.mios(auth);
  }

  @Post(':suscripcionId/revelar')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('autoservicio.usar')
  revelar(
    @Auth() auth: ContextoAuth,
    @Param('suscripcionId', idValido) suscripcionId: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.perfiles.revelarMio(auth, suscripcionId, cliente);
  }
}

/** Perfiles de Plataformas que el revendedor compró para sus clientes, con su contrato. */
@ApiTags('Revendedores: panel')
@Controller('revendedor/perfiles')
export class PerfilesRevendedorController {
  constructor(@Inject(PerfilesClienteService) private readonly perfiles: PerfilesClienteService) {}

  @Get()
  @RequierePermiso('reventa.usar')
  listar(@Auth() auth: ContextoAuth) {
    return this.perfiles.deRevendedor(auth);
  }

  @Post(':suscripcionId/revelar')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('reventa.usar')
  revelar(
    @Auth() auth: ContextoAuth,
    @Param('suscripcionId', idValido) suscripcionId: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.perfiles.revelarDeRevendedor(auth, suscripcionId, cliente);
  }
}

/** Lista del proveedor (TXT o CSV, leída en el navegador): revisar y luego importar. */
@ApiTags('Cuentas de servicio')
@Controller('cuentas/importar')
export class ImportarCuentasController {
  constructor(@Inject(ImportarCuentasService) private readonly importar: ImportarCuentasService) {}

  /** No escribe nada: dice qué filas son nuevas, cuáles ya están y qué cambió. */
  @Post('revisar')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(revisarImportacionSchema)
  revisar(
    @Auth() auth: ContextoAuth,
    @Body(validar(revisarImportacionSchema)) cuerpo: z.output<typeof revisarImportacionSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.importar.revisar(auth, cuerpo, cliente);
  }

  @Post()
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(importarCuentasSchema)
  crear(
    @Auth() auth: ContextoAuth,
    @Body(validar(importarCuentasSchema)) cuerpo: z.output<typeof importarCuentasSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.importar.importar(auth, cuerpo, cliente);
  }
}

/** Importación del Gestor viejo (G6), plataforma por plataforma. Solo administración. */
@ApiTags('Cuentas de servicio')
@Controller('cuentas/gestor')
export class ImportarGestorController {
  constructor(@Inject(ImportarGestorService) private readonly gestor: ImportarGestorService) {}

  @Get('lotes')
  @RequierePermiso('cuentas.gestionar')
  lotes() {
    return this.gestor.lotes();
  }

  /** No escribe nada: cuadra conteos y montos de lo que se importaría. */
  @Post('simular')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(importarGestorSchema)
  simular(
    @Auth() auth: ContextoAuth,
    @Body(validar(importarGestorSchema)) cuerpo: z.output<typeof importarGestorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestor.simular(auth, cuerpo, cliente);
  }

  @Post('importar')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(importarGestorSchema)
  importar(
    @Auth() auth: ContextoAuth,
    @Body(validar(importarGestorSchema)) cuerpo: z.output<typeof importarGestorSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestor.importar(auth, cuerpo, cliente);
  }

  /** Pasa el lote a otro servicio; con confirmar=false solo cuenta lo que cambiaría. */
  @Post('lotes/:id/plataforma')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(cambiarPlataformaLoteSchema)
  cambiarPlataforma(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(cambiarPlataformaLoteSchema))
    cuerpo: z.output<typeof cambiarPlataformaLoteSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestor.cambiarPlataforma(auth, id, cuerpo, cliente);
  }

  @Post('lotes/:id/deshacer')
  @HttpCode(204)
  @RequierePermiso('cuentas.gestionar')
  async deshacer(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    await this.gestor.revertir(auth, id, cliente);
  }
}
