import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Archivo, Prisma } from '@nv/db';
import { ErrorApp } from '../comun/errores.js';
import { ENTORNO } from '../comun/tokens.js';
import type { Entorno } from '../config/entorno.js';
import type { Deposito } from './deposito.js';
import { DepositoLocal } from './deposito-local.js';
import { DepositoS3 } from './deposito-s3.js';
import { detectarTipo, nombreSeguro, type TipoComprobante } from './tipos-archivo.js';

export interface ArchivoRecibido {
  buffer: Buffer;
  nombre: string | undefined;
}

/** Lo que recibe el navegador: los bytes, o un enlace firmado que caduca en segundos. */
export type EntregaArchivo = { contenido: Buffer } | { url: string };

const CLAVE_VALIDA = /^(comprobantes|medios|whatsapp)\/[0-9a-f-]{36}$/;
const noEncontrado = () => new ErrorApp(404, 'NO_ENCONTRADO', 'El archivo no existe.');

/**
 * Almacén de archivos. Guarda con un nombre aleatorio y solo se sirve a través de la API
 * con permisos. Por defecto, en disco (ALMACEN_DIR); con ALMACEN_PROVEEDOR=s3, en un
 * bucket privado. Al pasar a S3 no hay que mover nada: lo que ya estaba en disco se sigue
 * leyendo de ahí.
 */
@Injectable()
export class AlmacenService {
  private readonly logger = new Logger(AlmacenService.name);
  private readonly local: Deposito;
  private readonly remoto: Deposito | null;

  constructor(@Inject(ENTORNO) private readonly entorno: Entorno) {
    this.local = new DepositoLocal(entorno.ALMACEN_DIR);
    this.remoto =
      entorno.ALMACEN_PROVEEDOR === 's3'
        ? new DepositoS3({
            endpoint: entorno.ALMACEN_S3_ENDPOINT,
            region: entorno.ALMACEN_S3_REGION,
            bucket: entorno.ALMACEN_S3_BUCKET,
            claveId: entorno.ALMACEN_S3_CLAVE_ID,
            claveSecreta: entorno.ALMACEN_S3_CLAVE_SECRETA,
          })
        : null;
  }

  get tamanoMaximo(): number {
    return this.entorno.COMPROBANTE_MAX_MB * 1024 * 1024;
  }

  /** Verifica el tipo real, escribe el archivo y crea su registro dentro de la transacción. */
  async guardar(
    tx: Prisma.TransactionClient,
    archivo: ArchivoRecibido,
    subidoPorId: string,
  ): Promise<Archivo> {
    const tipo = detectarTipo(archivo.buffer);
    if (!tipo) {
      throw new ErrorApp(415, 'TIPO_NO_ADMITIDO', 'Sube el comprobante en JPG, PNG, WebP o PDF.', {
        comprobante: ['Sube el comprobante en JPG, PNG, WebP o PDF.'],
      });
    }
    if (archivo.buffer.length === 0 || archivo.buffer.length > this.tamanoMaximo) {
      throw new ErrorApp(
        413,
        'CONTENIDO_DEMASIADO_GRANDE',
        `El comprobante no puede superar ${this.entorno.COMPROBANTE_MAX_MB} MB.`,
      );
    }
    return this.escribir(tx, 'comprobantes', tipo, archivo, subidoPorId);
  }

  /**
   * Guarda una imagen del sitio (JPG, PNG o WebP, detectada por su contenido).
   * Nunca SVG ni PDF: se sirven públicamente.
   */
  async guardarImagen(
    tx: Prisma.TransactionClient,
    archivo: ArchivoRecibido,
    subidoPorId: string,
    maximoMb: number,
  ): Promise<Archivo> {
    const tipo = detectarTipo(archivo.buffer);
    if (!tipo || !tipo.startsWith('image/')) {
      throw new ErrorApp(415, 'TIPO_NO_ADMITIDO', 'Sube la imagen en JPG, PNG o WebP.', {
        archivo: ['Sube la imagen en JPG, PNG o WebP.'],
      });
    }
    const maximo = maximoMb * 1024 * 1024;
    if (archivo.buffer.length === 0 || archivo.buffer.length > maximo) {
      throw new ErrorApp(
        413,
        'CONTENIDO_DEMASIADO_GRANDE',
        `La imagen no puede superar ${Math.floor(maximo / 1024 / 1024)} MB.`,
      );
    }
    return this.escribir(tx, 'medios', tipo, archivo, subidoPorId, 'imagen');
  }

  private async escribir(
    tx: Prisma.TransactionClient,
    carpeta: 'comprobantes' | 'medios',
    tipo: TipoComprobante,
    archivo: ArchivoRecibido,
    subidoPorId: string,
    nombrePorDefecto?: string,
  ): Promise<Archivo> {
    const clave = `${carpeta}/${randomUUID()}`;
    await this.depositar(clave, archivo.buffer, tipo);
    return tx.archivo.create({
      data: {
        nombreOriginal: nombreSeguro(archivo.nombre, tipo, nombrePorDefecto),
        tipoMime: tipo,
        tamano: archivo.buffer.length,
        sha256: createHash('sha256').update(archivo.buffer).digest('hex'),
        clave,
        subidoPorId,
      },
    });
  }

  /**
   * Guarda un archivo de la bandeja de WhatsApp (imagen, audio…) sin registro
   * en «archivos»: el mensaje guarda la clave y su tipo. Solo se sirve con permiso.
   */
  async guardarWhatsApp(contenido: Buffer): Promise<string> {
    const clave = `whatsapp/${randomUUID()}`;
    await this.depositar(clave, contenido, 'application/octet-stream');
    return clave;
  }

  async leer(archivo: Pick<Archivo, 'clave'>): Promise<Buffer> {
    if (!CLAVE_VALIDA.test(archivo.clave)) throw noEncontrado();
    const { remoto } = this;
    const contenido =
      (remoto && (await this.conRemoto(() => remoto.leer(archivo.clave)))) ??
      (await this.local.leer(archivo.clave));
    if (!contenido) throw noEncontrado();
    return contenido;
  }

  /**
   * Un comprobante para quien ya pasó el control de permisos. Con S3, un enlace firmado de
   * un minuto (el archivo no pasa por la API); con disco, los bytes.
   */
  async entregar(
    archivo: Pick<Archivo, 'clave' | 'tipoMime' | 'nombreOriginal'>,
  ): Promise<EntregaArchivo> {
    if (!CLAVE_VALIDA.test(archivo.clave)) throw noEncontrado();
    const { remoto } = this;
    if (remoto) {
      const url = await this.conRemoto(() =>
        remoto.urlFirmada(archivo.clave, {
          tipoMime: archivo.tipoMime,
          nombre: archivo.nombreOriginal,
        }),
      );
      if (url) return { url };
    }
    const contenido = await this.local.leer(archivo.clave);
    if (!contenido) throw noEncontrado();
    return { contenido };
  }

  private async depositar(clave: string, contenido: Buffer, tipoMime: string): Promise<void> {
    const { remoto } = this;
    if (remoto) await this.conRemoto(() => remoto.escribir(clave, contenido, tipoMime));
    else await this.local.escribir(clave, contenido, tipoMime);
  }

  /** Un fallo del servicio externo no es «no existe»: se avisa para que se reintente. */
  private async conRemoto<T>(accion: () => Promise<T>): Promise<T> {
    try {
      return await accion();
    } catch (e) {
      this.logger.error(`El almacén S3 falló: ${e instanceof Error ? e.name : 'error'}`);
      throw new ErrorApp(
        503,
        'ALMACEN_NO_DISPONIBLE',
        'No pudimos acceder al archivo en este momento. Inténtalo de nuevo en unos minutos.',
      );
    }
  }
}
