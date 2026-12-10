import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  pedirTareaRobotSchema,
  plataformaRobotSchema,
  revisarPlataformaSchema,
  uuidSchema,
  vincularPcSchema,
} from '@nv/shared';
import type { z } from 'zod';
import {
  Auth,
  Cliente,
  type ContextoAuth,
  type InfoCliente,
  RequierePermiso,
} from '../comun/contexto.js';
import { DocCuerpo } from '../comun/documentacion.js';
import { validar } from '../comun/zod.pipe.js';
import { GestionAutomaticaService } from './gestion-automatica.service.js';

const idValido = validar(uuidSchema);
const plataformaValida = validar(plataformaRobotSchema);
const SIN_CACHE = 'private, no-store, max-age=0';
type Plataforma = z.output<typeof plataformaRobotSchema>;

/**
 * Gestión automática: pedir tareas (revisar, contraseña, dispositivos, perfiles, PIN)
 * que hace el programa de una PC vinculada (NV ACCESS o NV Robot), y vincular PCs.
 */
@ApiTags('Gestión automática')
@Controller('gestion-automatica')
export class GestionAutomaticaController {
  constructor(
    @Inject(GestionAutomaticaService) private readonly gestion: GestionAutomaticaService,
  ) {}

  /** PCs vinculadas para «Robot en tu PC». */
  @Get('pcs')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.gestionar')
  pcs() {
    return this.gestion.listarPcs();
  }

  /** Vincula una PC. Su llave se muestra una sola vez (la PC recibe claves de cuentas). */
  @Post('pcs')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.revelar')
  @DocCuerpo(vincularPcSchema)
  vincularPc(
    @Auth() auth: ContextoAuth,
    @Body(validar(vincularPcSchema)) cuerpo: z.output<typeof vincularPcSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.vincularPc(auth, cuerpo.nombre, cuerpo.programa, cliente);
  }

  /** Quita una PC: su llave deja de servir. */
  @Delete('pcs/:id')
  @RequierePermiso('cuentas.gestionar')
  quitarPc(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.quitarPc(auth, id, cliente);
  }

  /** Cuántas tareas quedan pendientes, por plataforma. */
  @Get('pendientes')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.gestionar')
  pendientes() {
    return this.gestion.pendientes();
  }

  /** Cancela todas las tareas pendientes (en cola o en curso) de todas las plataformas. */
  @Post('pendientes/cancelar')
  @HttpCode(200)
  @RequierePermiso('cuentas.gestionar')
  cancelarPendientes(@Auth() auth: ContextoAuth, @Cliente() cliente: InfoCliente) {
    return this.gestion.cancelarPendientes(auth, cliente);
  }

  @Post('tareas/:id/cancelar')
  @HttpCode(200)
  @RequierePermiso('cuentas.gestionar')
  cancelar(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.cancelar(auth, id, cliente);
  }

  /** Cuentas de la plataforma, su última revisión, sus perfiles frente a la web y sus tareas. */
  @Get(':plataforma')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.ver')
  listar(@Param('plataforma', plataformaValida) plataforma: Plataforma) {
    return this.gestion.listar(plataforma);
  }

  /** Revisa ahora las cuentas pedidas (o todas), una a la vez, en segundo plano. */
  @Post(':plataforma/revisar')
  @HttpCode(202)
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(revisarPlataformaSchema)
  revisar(
    @Auth() auth: ContextoAuth,
    @Param('plataforma', plataformaValida) plataforma: Plataforma,
    @Body(validar(revisarPlataformaSchema)) cuerpo: z.output<typeof revisarPlataformaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.revisar(auth, plataforma, cuerpo, cliente);
  }

  /** Cancela todas las tareas en cola de la plataforma (las que ninguna PC tomó aún). */
  @Post(':plataforma/cancelar-cola')
  @HttpCode(200)
  @RequierePermiso('cuentas.gestionar')
  cancelarCola(
    @Auth() auth: ContextoAuth,
    @Param('plataforma', plataformaValida) plataforma: Plataforma,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.cancelarCola(auth, plataforma, cliente);
  }

  /** Pide un cambio en una cuenta (contraseña, dispositivos, perfiles o PIN). */
  @Post(':plataforma/cuentas/:cuentaId/tareas')
  @HttpCode(202)
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(pedirTareaRobotSchema)
  pedir(
    @Auth() auth: ContextoAuth,
    @Param('plataforma', plataformaValida) plataforma: Plataforma,
    @Param('cuentaId', idValido) cuentaId: string,
    @Body(validar(pedirTareaRobotSchema)) cuerpo: z.output<typeof pedirTareaRobotSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.pedir(auth, plataforma, cuentaId, cuerpo, cliente);
  }

  /** Olvida algo que el robot aprendió mal de una persona. */
  @Delete(':plataforma/aprendizajes/:id')
  @RequierePermiso('cuentas.gestionar')
  olvidar(
    @Auth() auth: ContextoAuth,
    @Param('plataforma', plataformaValida) plataforma: Plataforma,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.olvidar(auth, plataforma, id, cliente);
  }
}
