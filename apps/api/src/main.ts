import { Logger } from '@nestjs/common';
import { crearAplicacion } from './aplicacion.js';
import { iniciarReporte } from './comun/reporte.js';
import { cargarEntorno } from './config/entorno.js';

const entorno = cargarEntorno();
iniciarReporte(entorno, 'api');
const app = await crearAplicacion(entorno);
await app.listen({ port: entorno.API_PUERTO, host: '0.0.0.0' });
new Logger('API').log(`Escuchando en http://localhost:${entorno.API_PUERTO}/api/v1`);
