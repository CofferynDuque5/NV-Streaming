import { Controller, Get, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { paisDePeticion, PermiteSinLicencia, Publica } from '../comun/contexto.js';

@ApiTags('Salud')
@Controller('ubicacion')
export class UbicacionController {
  /**
   * País de la conexión de quien llama. La web pasa la IP de quien visita en X-Real-IP
   * (no en la URL, para que no quede en registros). No se guarda nada.
   */
  @Publica()
  @PermiteSinLicencia()
  @Get('pais')
  pais(@Req() peticion: FastifyRequest) {
    return { pais: paisDePeticion(peticion) };
  }
}
