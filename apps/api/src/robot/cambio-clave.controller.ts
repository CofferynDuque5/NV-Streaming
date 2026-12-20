import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type PrismaClient } from '@nv/db';
import { marcarClaveCambiadaSchema, uuidSchema } from '@nv/shared';
import { type z } from 'zod';
import {
  Auth,
  Cliente,
  type ContextoAuth,
  type InfoCliente,
  RequierePermiso,
} from '../comun/contexto.js';
import { PRISMA } from '../comun/tokens.js';
import { validar } from '../comun/zod.pipe.js';
import { revendedorPropio } from '../revendedores/libro-mayor.js';
import { GestionAutomaticaService } from './gestion-automatica.service.js';

const idValido = validar(uuidSchema);
const SIN_CACHE = 'private, no-store, max-age=0';

/**
 * «Cambiar contraseña» de una cuenta individual de Netflix desde «Mis accesos»: lo hace
 * NV ACCESS en la PC (NVPN del país de la cuenta y enlace de restablecer) y la clave
 * nueva aparece en los datos del perfil al terminar.
 */
@ApiTags('Autoservicio del cliente')
@Controller('mi/perfiles')
export class MiCambioClaveController {
  constructor(
    @Inject(GestionAutomaticaService) private readonly gestion: GestionAutomaticaService,
  ) {}

  @Post(':suscripcionId/cambiar-clave')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('autoservicio.usar')
  pedir(
    @Auth() auth: ContextoAuth,
    @Param('suscripcionId', idValido) suscripcionId: string,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.pedirCambioClave(
      auth,
      suscripcionId,
      { cliente: { usuarioId: auth.usuario.id } },
      cliente,
    );
  }

  @Get(':suscripcionId/cambiar-clave')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('autoservicio.usar')
  estado(@Auth() auth: ContextoAuth, @Param('suscripcionId', idValido) suscripcionId: string) {
    return this.gestion.estadoCambioClave(suscripcionId, {
      cliente: { usuarioId: auth.usuario.id },
    });
  }

  @Post(':suscripcionId/cambiar-clave/hecho')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('autoservicio.usar')
  marcar(
    @Auth() auth: ContextoAuth,
    @Param('suscripcionId', idValido) suscripcionId: string,
    @Body(validar(marcarClaveCambiadaSchema)) cuerpo: z.output<typeof marcarClaveCambiadaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    return this.gestion.marcarClaveCambiada(
      auth,
      suscripcionId,
      { cliente: { usuarioId: auth.usuario.id } },
      cliente,
      cuerpo.clave,
    );
  }
}

/** Lo mismo desde «Accesos de clientes» del revendedor, para un perfil de su cartera. */
@ApiTags('Revendedores: panel')
@Controller('revendedor/perfiles')
export class RevendedorCambioClaveController {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(GestionAutomaticaService) private readonly gestion: GestionAutomaticaService,
  ) {}

  @Post(':suscripcionId/cambiar-clave')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('reventa.usar')
  async pedir(
    @Auth() auth: ContextoAuth,
    @Param('suscripcionId', idValido) suscripcionId: string,
    @Cliente() cliente: InfoCliente,
  ) {
    const r = await revendedorPropio(auth, this.prisma);
    return this.gestion.pedirCambioClave(auth, suscripcionId, { revendedorId: r.id }, cliente);
  }

  @Get(':suscripcionId/cambiar-clave')
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('reventa.usar')
  async estado(
    @Auth() auth: ContextoAuth,
    @Param('suscripcionId', idValido) suscripcionId: string,
  ) {
    const r = await revendedorPropio(auth, this.prisma);
    return this.gestion.estadoCambioClave(suscripcionId, { revendedorId: r.id });
  }

  @Post(':suscripcionId/cambiar-clave/hecho')
  @HttpCode(200)
  @Header('Cache-Control', SIN_CACHE)
  @RequierePermiso('reventa.usar')
  async marcar(
    @Auth() auth: ContextoAuth,
    @Param('suscripcionId', idValido) suscripcionId: string,
    @Body(validar(marcarClaveCambiadaSchema)) cuerpo: z.output<typeof marcarClaveCambiadaSchema>,
    @Cliente() cliente: InfoCliente,
  ) {
    const r = await revendedorPropio(auth, this.prisma);
    return this.gestion.marcarClaveCambiada(
      auth,
      suscripcionId,
      { revendedorId: r.id },
      cliente,
      cuerpo.clave,
    );
  }
}
