import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type AjustesTelegramEntrada,
  ajustesTelegramSchema,
  type ConectarTelegramEntrada,
  conectarTelegramSchema,
} from '@nv/shared';
import { z } from 'zod';
import { ClientesService } from '../clientes/clientes.service.js';
import {
  Auth,
  Cliente,
  type ContextoAuth,
  type InfoCliente,
  RequierePermiso,
} from '../comun/contexto.js';
import { DocCuerpo } from '../comun/documentacion.js';
import { validar } from '../comun/zod.pipe.js';
import { LimitesService } from '../limites/limites.service.js';
import { TelegramBotService } from './telegram-bot.service.js';
import { type DuenoTelegram, TelegramVinculosService } from './telegram-vinculos.service.js';

const idValido = validar(z.uuid({ error: 'Identificador no válido.' }));
const LIMITE_CONECTAR = { maximo: 10, ventanaSegundos: 3600 };
const LIMITE_ENLACES = { maximo: 20, ventanaSegundos: 3600 };

/** El bot de Telegram de la empresa: conectarlo, encender los avisos y elegir cuáles. */
@ApiTags('Automatizaciones')
@Controller('telegram')
export class TelegramController {
  constructor(
    @Inject(TelegramBotService) private readonly bot: TelegramBotService,
    @Inject(LimitesService) private readonly limites: LimitesService,
  ) {}

  @Get()
  @RequierePermiso('automatizaciones.ver')
  ver() {
    return this.bot.panel();
  }

  /** Comprueba el token con Telegram y lo guarda cifrado. No se vuelve a mostrar. */
  @Post('conexion')
  @RequierePermiso('automatizaciones.configurar')
  @HttpCode(200)
  @DocCuerpo(conectarTelegramSchema)
  async conectar(
    @Auth() auth: ContextoAuth,
    @Body(validar(conectarTelegramSchema)) cuerpo: ConectarTelegramEntrada,
    @Cliente() cliente: InfoCliente,
  ) {
    await this.limites.consumir(`telegram:conectar:${auth.usuario.id}`, LIMITE_CONECTAR);
    return this.bot.conectar(auth, cuerpo.token, cliente);
  }

  @Delete('conexion')
  @RequierePermiso('automatizaciones.configurar')
  desconectar(@Auth() auth: ContextoAuth, @Cliente() cliente: InfoCliente) {
    return this.bot.desconectar(auth, cliente);
  }

  @Put()
  @RequierePermiso('automatizaciones.configurar')
  @DocCuerpo(ajustesTelegramSchema)
  guardar(
    @Auth() auth: ContextoAuth,
    @Body(validar(ajustesTelegramSchema)) cuerpo: AjustesTelegramEntrada,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.bot.guardar(auth, cuerpo, cliente);
  }
}

/** El Telegram de cada persona: el suyo (cliente o revendedor) o, el equipo, el de un cliente. */
@ApiTags('Telegram')
@Controller()
export class VinculoTelegramController {
  constructor(
    @Inject(TelegramVinculosService) private readonly vinculos: TelegramVinculosService,
    @Inject(ClientesService) private readonly clientes: ClientesService,
    @Inject(LimitesService) private readonly limites: LimitesService,
  ) {}

  private async clientePropio(auth: ContextoAuth): Promise<DuenoTelegram> {
    return { clienteId: (await this.clientes.deUsuario(auth.usuario)).id };
  }

  private async enlace(
    auth: ContextoAuth,
    dueno: DuenoTelegram,
    por: 'propio' | 'equipo',
    cliente: InfoCliente,
  ) {
    await this.limites.consumir(`telegram:enlace:${auth.usuario.id}`, LIMITE_ENLACES);
    return this.vinculos.crearEnlace(dueno, por, { id: auth.usuario.id, cliente });
  }

  private async quitar(auth: ContextoAuth, dueno: DuenoTelegram, cliente: InfoCliente) {
    await this.vinculos.desvincular(dueno, { id: auth.usuario.id, cliente });
    return this.vinculos.estado(dueno);
  }

  @Get('autoservicio/telegram')
  @RequierePermiso('autoservicio.usar')
  async verMio(@Auth() auth: ContextoAuth) {
    return this.vinculos.estado(await this.clientePropio(auth));
  }

  @Post('autoservicio/telegram/enlace')
  @RequierePermiso('autoservicio.usar')
  async enlaceMio(@Auth() auth: ContextoAuth, @Cliente() cliente: InfoCliente) {
    return this.enlace(auth, await this.clientePropio(auth), 'propio', cliente);
  }

  @Delete('autoservicio/telegram')
  @RequierePermiso('autoservicio.usar')
  async quitarMio(@Auth() auth: ContextoAuth, @Cliente() cliente: InfoCliente) {
    return this.quitar(auth, await this.clientePropio(auth), cliente);
  }

  @Get('revendedor/telegram')
  @RequierePermiso('reventa.usar')
  async verRevendedor(@Auth() auth: ContextoAuth) {
    return this.vinculos.estado(await this.vinculos.revendedorDe(auth.usuario.id));
  }

  @Post('revendedor/telegram/enlace')
  @RequierePermiso('reventa.usar')
  async enlaceRevendedor(@Auth() auth: ContextoAuth, @Cliente() cliente: InfoCliente) {
    return this.enlace(auth, await this.vinculos.revendedorDe(auth.usuario.id), 'propio', cliente);
  }

  @Delete('revendedor/telegram')
  @RequierePermiso('reventa.usar')
  async quitarRevendedor(@Auth() auth: ContextoAuth, @Cliente() cliente: InfoCliente) {
    return this.quitar(auth, await this.vinculos.revendedorDe(auth.usuario.id), cliente);
  }

  @Get('clientes/:id/telegram')
  @RequierePermiso('clientes.ver')
  async verDeCliente(@Param('id', idValido) id: string) {
    await this.vinculos.exigirCliente(id);
    return this.vinculos.estado({ clienteId: id });
  }

  /** Para copiarlo y mandárselo al cliente: el equipo no puede vincular por él. */
  @Post('clientes/:id/telegram/enlace')
  @RequierePermiso('clientes.gestionar')
  async enlaceDeCliente(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    await this.vinculos.exigirCliente(id);
    return this.enlace(auth, { clienteId: id }, 'equipo', cliente);
  }

  @Delete('clientes/:id/telegram')
  @RequierePermiso('clientes.gestionar')
  async quitarDeCliente(
    @Auth() auth: ContextoAuth,
    @Param('id', idValido) id: string,
    @Cliente() cliente: InfoCliente,
  ) {
    await this.vinculos.exigirCliente(id);
    return this.quitar(auth, { clienteId: id }, cliente);
  }
}
