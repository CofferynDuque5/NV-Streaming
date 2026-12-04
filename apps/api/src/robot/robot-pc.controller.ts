import { readFile } from 'node:fs/promises';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Res,
  Headers as Headers_,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import {
  aprenderPcSchema,
  ayudaPcSchema,
  codigoPcSchema,
  finTareaPcSchema,
  uuidSchema,
} from '@nv/shared';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { OrigenExterno, Publica } from '../comun/contexto.js';
import { Errores } from '../comun/errores.js';
import { validar } from '../comun/zod.pipe.js';
import { GestionAutomaticaService } from './gestion-automatica.service.js';
import { LLAVE_PC } from './pc/protocolo.js';

const idValido = validar(uuidSchema);
const SIN_CACHE = 'private, no-store, max-age=0';
/** El programa ya empacado (lo deja `pnpm build` junto a la API compilada). */
const PROGRAMA = new URL('../robot-pc/nv-robot.mjs', import.meta.url);

/**
 * «Robot en tu PC»: el programa NV Robot de una PC vinculada pide tareas de Disney+ y
 * Prime Video, las hace en el Chrome de esa PC y avisa cómo le fue. Cada pedido lleva
 * la llave de la PC en una cabecera (no hay sesión ni cookie). Las tareas llevan la
 * clave de la cuenta, así que solo las recibe una PC vinculada desde el panel.
 */
@ApiExcludeController()
@Publica()
@OrigenExterno()
@Controller('robot-pc')
export class RobotPcController {
  constructor(
    @Inject(GestionAutomaticaService) private readonly gestion: GestionAutomaticaService,
  ) {}

  private pc(llave: string | string[] | undefined) {
    return this.gestion.pcDeLlave(typeof llave === 'string' ? llave : undefined);
  }

  /** El programa para la PC (no lleva datos: sin la llave no hace nada). */
  @Get('programa')
  async programa(@Res() res: FastifyReply) {
    const codigo = await readFile(PROGRAMA).catch(() => null);
    if (!codigo) throw Errores.noEncontrado('El programa');
    await res
      .header('Content-Type', 'text/javascript; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="nv-robot.mjs"')
      .header('Cache-Control', 'no-cache')
      .send(codigo);
  }

  /** Comprueba la llave y dice el nombre con que quedó vinculada la PC. */
  @Get('yo')
  @Header('Cache-Control', SIN_CACHE)
  async yo(@Headers_() h: Record<string, string | string[] | undefined>) {
    const pc = await this.pc(h[LLAVE_PC]);
    return { nombre: pc.nombre };
  }

  /** La siguiente tarea para esta PC (null: no hay). */
  @Post('tomar')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  async tomar(@Headers_() h: Record<string, string | string[] | undefined>) {
    const pc = await this.pc(h[LLAVE_PC]);
    return { tarea: await this.gestion.tomarPc(pc) };
  }

  @Get('tareas/:id/estado')
  @Header('Cache-Control', SIN_CACHE)
  async estado(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
  ) {
    return this.gestion.estadoPc(await this.pc(h[LLAVE_PC]), id);
  }

  /** El robot espera a la persona frente a la PC (o ya siguió). */
  @Post('tareas/:id/ayuda')
  @HttpCode(200)
  async ayuda(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(ayudaPcSchema)) cuerpo: z.output<typeof ayudaPcSchema>,
  ) {
    return this.gestion.ayudaPc(await this.pc(h[LLAVE_PC]), id, cuerpo.mensaje, true);
  }

  @Post('tareas/:id/seguir')
  @HttpCode(200)
  async seguir(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
  ) {
    return this.gestion.ayudaPc(await this.pc(h[LLAVE_PC]), id, '', false);
  }

  /** Código que mandó la plataforma (de tus buzones o del proveedor). */
  @Post('tareas/:id/codigo')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  async codigo(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(codigoPcSchema)) cuerpo: z.output<typeof codigoPcSchema>,
  ) {
    return this.gestion.codigoPc(await this.pc(h[LLAVE_PC]), id, new Date(cuerpo.desde));
  }

  @Post('tareas/:id/aprender')
  @HttpCode(200)
  async aprender(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(aprenderPcSchema)) cuerpo: z.output<typeof aprenderPcSchema>,
  ) {
    return this.gestion.aprenderPc(await this.pc(h[LLAVE_PC]), id, cuerpo.paso, cuerpo.texto);
  }

  /** Cómo terminó: el resultado y la sesión, o el error. */
  @Post('tareas/:id/fin')
  @HttpCode(200)
  async fin(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(finTareaPcSchema)) cuerpo: z.output<typeof finTareaPcSchema>,
  ) {
    return this.gestion.finPc(await this.pc(h[LLAVE_PC]), id, cuerpo);
  }
}
