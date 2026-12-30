import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Logger } from '@nestjs/common';
import { ipPublica, paisValido } from '@nv/shared';
import { type CountryResponse, Reader } from 'mmdb-lib';

/**
 * Base gratuita «IP to Country Lite» de DB-IP (CC BY 4.0, con el enlace en el pie de la
 * tienda). Viene como dependencia de npm: no hay claves, descargas ni consultas externas.
 * Se renueva subiendo la versión del paquete.
 */
const PAQUETE = '@ip-location-db/dbip-country-mmdb';

let base: Reader<CountryResponse> | null | undefined;

/** Se carga en la primera consulta (unos 8 MB) y queda en memoria. */
function leerBase() {
  if (base !== undefined) return base;
  try {
    const carpeta = dirname(createRequire(import.meta.url).resolve(`${PAQUETE}/package.json`));
    base = new Reader(readFileSync(join(carpeta, 'dbip-country.mmdb')));
  } catch (error) {
    base = null;
    new Logger('Ubicacion').error(`No se pudo abrir la base de países: ${String(error)}`);
  }
  return base;
}

/** País (ISO de 2 letras) de una IP pública, o null si es interna, inválida o desconocida. */
export function paisDeIp(entrada: string | null | undefined): string | null {
  const ip = ipPublica(entrada);
  if (!ip) return null;
  try {
    // Esta base guarda solo el código, no la ficha completa que describe el tipo de la librería.
    const ficha = leerBase()?.get(ip) as { country_code?: unknown } | null | undefined;
    return paisValido(ficha?.country_code);
  } catch {
    return null;
  }
}
