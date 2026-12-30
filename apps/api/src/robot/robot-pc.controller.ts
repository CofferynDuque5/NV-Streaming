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
  Query,
  Res,
  Headers as Headers_,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import {
  aprenderPcSchema,
  cancelarPcSchema,
  ayudaPcSchema,
  buscarCuentaPcSchema,
  pedirTareaPcSchema,
  codigoPcSchema,
  tomarPcSchema,
  MAX_TAREAS_PC,
  fechaCuentaPcSchema,
  finTareaPcSchema,
  listaCuentasPcSchema,
  revisarCuentasPcSchema,
  uuidSchema,
} from '@nv/shared';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { OrigenExterno, Publica } from '../comun/contexto.js';
import { Errores } from '../comun/errores.js';
import { validar } from '../comun/zod.pipe.js';
import { PanelPcService } from './panel-pc.service.js';
import { PcsRobotService } from './pcs-robot.service.js';
import { ResultadoTareasService } from './resultado-tareas.service.js';
import { TareasPcService } from './tareas-pc.service.js';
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
    @Inject(PanelPcService) private readonly panelPc: PanelPcService,
    @Inject(PcsRobotService) private readonly pcsRobot: PcsRobotService,
    @Inject(ResultadoTareasService) private readonly resultados: ResultadoTareasService,
    @Inject(TareasPcService) private readonly tareasPc: TareasPcService,
  ) {}

  private pc(llave: string | string[] | undefined) {
    return this.pcsRobot.pcDeLlave(typeof llave === 'string' ? llave : undefined);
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
  async tomar(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Body(validar(tomarPcSchema)) cuerpo: z.output<typeof tomarPcSchema>,
  ) {
    const pc = await this.pc(h[LLAVE_PC]);
    // `max`: NV ACCESS sabe cuántas puede hacer a la vez (los paneles viejos no lo dicen: una).
    return { tarea: await this.tareasPc.tomarPc(pc, cuerpo.enCurso), max: MAX_TAREAS_PC };
  }

  @Get('tareas/:id/estado')
  @Header('Cache-Control', SIN_CACHE)
  async estado(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
  ) {
    return this.tareasPc.estadoPc(await this.pc(h[LLAVE_PC]), id);
  }

  /** El robot espera a la persona frente a la PC (o ya siguió). */
  @Post('tareas/:id/ayuda')
  @HttpCode(200)
  async ayuda(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(ayudaPcSchema)) cuerpo: z.output<typeof ayudaPcSchema>,
  ) {
    return this.tareasPc.ayudaPc(await this.pc(h[LLAVE_PC]), id, cuerpo.mensaje, true);
  }

  @Post('tareas/:id/seguir')
  @HttpCode(200)
  async seguir(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
  ) {
    return this.tareasPc.ayudaPc(await this.pc(h[LLAVE_PC]), id, '', false);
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
    return this.tareasPc.codigoPc(await this.pc(h[LLAVE_PC]), id, new Date(cuerpo.desde));
  }

  /** Corte de Spotify o clave de Netflix: el enlace para crear la contraseña nueva (de tus buzones). */
  @Post('tareas/:id/enlace')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  async enlace(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(codigoPcSchema)) cuerpo: z.output<typeof codigoPcSchema>,
  ) {
    return this.tareasPc.enlacePc(await this.pc(h[LLAVE_PC]), id, new Date(cuerpo.desde));
  }

  @Post('tareas/:id/aprender')
  @HttpCode(200)
  async aprender(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(aprenderPcSchema)) cuerpo: z.output<typeof aprenderPcSchema>,
  ) {
    return this.tareasPc.aprenderPc(await this.pc(h[LLAVE_PC]), id, cuerpo.paso, cuerpo.texto);
  }

  // ── NV Cuentas: NV ACCESS busca cuentas del panel y pide tareas ────────────

  /** La cuenta del panel con ese correo (null: no está). Nunca la clave ni los PIN. */
  @Get('cuentas')
  @Header('Cache-Control', SIN_CACHE)
  async cuenta(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Query(validar(buscarCuentaPcSchema)) q: z.output<typeof buscarCuentaPcSchema>,
  ) {
    return { cuenta: await this.panelPc.cuentaPc(await this.pc(h[LLAVE_PC]), q.correo) };
  }

  @Post('cuentas/:id/tareas')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  async pedir(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(pedirTareaPcSchema)) cuerpo: z.output<typeof pedirTareaPcSchema>,
  ) {
    return { tarea: await this.panelPc.pedirPc(await this.pc(h[LLAVE_PC]), id, cuerpo) };
  }

  /** Las cuentas de una plataforma (con dominio, solo las de ese correo). */
  @Get('lista')
  @Header('Cache-Control', SIN_CACHE)
  async lista(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Query(validar(listaCuentasPcSchema)) q: z.output<typeof listaCuentasPcSchema>,
  ) {
    return {
      cuentas: await this.panelPc.listaPc(await this.pc(h[LLAVE_PC]), q.plataforma, q.dominio),
    };
  }

  /** Pone a revisar varias cuentas; la PC las hace una por una. */
  @Post('revisar')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  async revisarVarias(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Body(validar(revisarCuentasPcSchema)) cuerpo: z.output<typeof revisarCuentasPcSchema>,
  ) {
    return this.panelPc.revisarPc(await this.pc(h[LLAVE_PC]), cuerpo.cuentaIds);
  }

  /** Cancela una tarea, o todas las que esperan en la cola. */
  @Post('cancelar')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  async cancelar(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Body(validar(cancelarPcSchema)) cuerpo: z.output<typeof cancelarPcSchema>,
  ) {
    return this.panelPc.cancelarPc(await this.pc(h[LLAVE_PC]), cuerpo);
  }

  /** Pone la fecha de renovación de la cuenta (la persona lo pidió con un botón). */
  @Post('cuentas/:id/fecha')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  async fecha(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(fechaCuentaPcSchema)) cuerpo: z.output<typeof fechaCuentaPcSchema>,
  ) {
    return this.panelPc.fechaPc(await this.pc(h[LLAVE_PC]), id, cuerpo.fecha);
  }

  /** Cómo va una tarea (para mostrar el avance en NV ACCESS). */
  @Get('tareas/:id')
  @Header('Cache-Control', SIN_CACHE)
  async ver(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
  ) {
    return { tarea: await this.panelPc.verTareaPc(await this.pc(h[LLAVE_PC]), id) };
  }

  /** Cómo terminó: el resultado y la sesión, o el error. */
  @Post('tareas/:id/fin')
  @HttpCode(200)
  async fin(
    @Headers_() h: Record<string, string | string[] | undefined>,
    @Param('id', idValido) id: string,
    @Body(validar(finTareaPcSchema)) cuerpo: z.output<typeof finTareaPcSchema>,
  ) {
    return this.resultados.finPc(await this.pc(h[LLAVE_PC]), id, cuerpo);
  }
}
