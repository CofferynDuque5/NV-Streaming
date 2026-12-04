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
  Put,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  configRobotSchema,
  configSalidaPlataformaSchema,
  gestoAyudaSchema,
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
 * Gestión automática de Disney+ y Prime Video: revisar cuentas y hacer cambios
 * (contraseña, dispositivos, perfiles, PIN), con ayuda en vivo cuando el robot la pide.
 */
@ApiTags('Gestión automática')
@Controller('gestion-automatica')
export class GestionAutomaticaController {
  constructor(
    @Inject(GestionAutomaticaService) private readonly gestion: GestionAutomaticaService,
  ) {}

  /** Lo que ve el robot mientras espera ayuda (imagen de la página). Ve datos de la cuenta. */
  @Get('tareas/:id/pantalla')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.revelar')
  pantalla(@Param('id', idValido) id: string) {
    return this.gestion.pantalla(id);
  }

  /** Clic, texto, tecla o rueda sobre la pantalla del robot; «Listo» o «Cancelar». */
  @Post('tareas/:id/pantalla')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('cuentas.revelar')
  @DocCuerpo(gestoAyudaSchema)
  gesto(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Body(validar(gestoAyudaSchema)) cuerpo: z.output<typeof gestoAyudaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.gesto(auth, id, cuerpo, cliente);
  }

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
    return this.gestion.vincularPc(auth, cuerpo.nombre, cliente);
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

  /** País de las IP del proxy para esta plataforma. */
  @Put(':plataforma/config')
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(configRobotSchema)
  config(
    @Auth() auth: ContextoAuth,
    @Param('plataforma', plataformaValida) plataforma: Plataforma,
    @Body(validar(configRobotSchema)) cuerpo: z.output<typeof configRobotSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.guardarPais(auth, plataforma, cuerpo.pais, cliente);
  }

  /** Por dónde sale el robot en esta plataforma: proxy, tu internet o el servidor. */
  @Put(':plataforma/salida')
  @RequierePermiso('cuentas.gestionar')
  @DocCuerpo(configSalidaPlataformaSchema)
  salida(
    @Auth() auth: ContextoAuth,
    @Param('plataforma', plataformaValida) plataforma: Plataforma,
    @Body(validar(configSalidaPlataformaSchema))
    cuerpo: z.output<typeof configSalidaPlataformaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.guardarSalida(auth, plataforma, cuerpo.salida, cliente);
  }

  /** Sale como saldría el robot y muestra la IP y el país, sin entrar a la plataforma. */
  @Post(':plataforma/salida/probar')
  @HttpCode(200)
  @RequierePermiso('cuentas.gestionar')
  probarSalida(@Param('plataforma', plataformaValida) plataforma: Plataforma) {
    return this.gestion.probarSalida(plataforma);
  }
}
