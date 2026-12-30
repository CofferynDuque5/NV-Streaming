/** Dónde se guardan los bytes de los archivos. Las claves son «carpeta/uuid». */
export interface Deposito {
  escribir(clave: string, contenido: Buffer, tipoMime: string): Promise<void>;
  /** `null` si el archivo no existe. */
  leer(clave: string): Promise<Buffer | null>;
  /**
   * Enlace privado que caduca solo, para que el navegador descargue directo del depósito.
   * `null` si el depósito no los ofrece o no tiene ese archivo.
   */
  urlFirmada(clave: string, archivo: { tipoMime: string; nombre: string }): Promise<string | null>;
}
