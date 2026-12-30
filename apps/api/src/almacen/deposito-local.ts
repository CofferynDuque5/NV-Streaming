import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { Deposito } from './deposito.js';

/** Archivos en una carpeta del servidor (ALMACEN_DIR), fuera de cualquier carpeta pública. */
export class DepositoLocal implements Deposito {
  private readonly raiz: string;

  constructor(carpeta: string) {
    this.raiz = isAbsolute(carpeta) ? carpeta : resolve(process.cwd(), carpeta);
  }

  async escribir(clave: string, contenido: Buffer): Promise<void> {
    const ruta = join(this.raiz, clave);
    // Legibles por el grupo de la API (1000): el servicio de copias de seguridad corre con
    // otro usuario del servidor y ese grupo. El resto de usuarios no los ve.
    await mkdir(dirname(ruta), { recursive: true, mode: 0o750 });
    await writeFile(ruta, contenido, { mode: 0o640, flag: 'wx' });
  }

  async leer(clave: string): Promise<Buffer | null> {
    try {
      return await readFile(join(this.raiz, clave));
    } catch {
      return null;
    }
  }

  async urlFirmada(): Promise<null> {
    return null;
  }
}
