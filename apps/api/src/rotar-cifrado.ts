import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NucleoModule } from './nucleo/nucleo.module.js';
import { cargarEntorno } from './config/entorno.js';
import { RotacionCifradoService } from './seguridad/rotacion-cifrado.service.js';

/**
 * Vuelve a cifrar toda la base con CLAVE_CIFRADO (la nueva). Necesita las claves
 * anteriores en CLAVES_CIFRADO_ANTERIORES y la API y el trabajador detenidos.
 * En el servidor lo lanza infra/rotar-clave.sh; en desarrollo:
 *   node --env-file=../../.env dist/rotar-cifrado.js   (desde apps/api)
 * Termina con código 0 solo si ya no queda nada con una clave anterior.
 */
const app = await NestFactory.createApplicationContext(
  {
    module: class ModuloRotacion {},
    imports: [NucleoModule.con(cargarEntorno())],
    providers: [RotacionCifradoService],
  },
  { logger: ['error', 'warn', 'log'] },
);
const r = await app.get(RotacionCifradoService).rotar();
await app.close();
console.log(JSON.stringify(r, null, 2));
if (Object.keys(r.pendientes).length > 0) {
  console.error('Quedan valores con una clave anterior: NO la quites de la configuración.');
  process.exitCode = 1;
} else {
  console.log('Todo usa la clave nueva: ya puedes vaciar CLAVES_CIFRADO_ANTERIORES.');
}
