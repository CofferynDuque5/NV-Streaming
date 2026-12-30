import type { S3Client } from '@aws-sdk/client-s3';
import type { Deposito } from './deposito.js';

export interface AjustesS3 {
  endpoint: string;
  region: string;
  bucket: string;
  claveId: string;
  claveSecreta: string;
}

/** Vida de los enlaces firmados: lo justo para abrir el archivo desde el panel. */
export const SEGUNDOS_URL_FIRMADA = 60;

const noExiste = (e: unknown) =>
  e instanceof Error &&
  (e.name === 'NoSuchKey' ||
    e.name === 'NotFound' ||
    (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404);

/**
 * Archivos en un bucket privado con API de S3: Cloudflare R2, Supabase Storage, Backblaze
 * B2, MinIO… El SDK se carga solo cuando hace falta: con disco local no ocupa memoria.
 */
export class DepositoS3 implements Deposito {
  private cliente: S3Client | null = null;

  constructor(private readonly ajustes: AjustesS3) {}

  private async sdk() {
    const s3 = await import('@aws-sdk/client-s3');
    const { endpoint, region, claveId, claveSecreta } = this.ajustes;
    this.cliente ??= new s3.S3Client({
      endpoint,
      region,
      // Con el bucket en la ruta: es la forma que admiten todos los servicios compatibles.
      forcePathStyle: true,
      credentials: { accessKeyId: claveId, secretAccessKey: claveSecreta },
      // Las sumas CRC nuevas de AWS no las admiten todos los servicios compatibles.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
    });
    return { s3, cliente: this.cliente };
  }

  async escribir(clave: string, contenido: Buffer, tipoMime: string): Promise<void> {
    const { s3, cliente } = await this.sdk();
    await cliente.send(
      new s3.PutObjectCommand({
        Bucket: this.ajustes.bucket,
        Key: clave,
        Body: contenido,
        ContentType: tipoMime,
      }),
    );
  }

  async leer(clave: string): Promise<Buffer | null> {
    const { s3, cliente } = await this.sdk();
    try {
      const r = await cliente.send(
        new s3.GetObjectCommand({ Bucket: this.ajustes.bucket, Key: clave }),
      );
      return r.Body ? Buffer.from(await r.Body.transformToByteArray()) : null;
    } catch (e) {
      if (noExiste(e)) return null;
      throw e;
    }
  }

  async urlFirmada(
    clave: string,
    archivo: { tipoMime: string; nombre: string },
  ): Promise<string | null> {
    const { s3, cliente } = await this.sdk();
    const objeto = { Bucket: this.ajustes.bucket, Key: clave };
    try {
      await cliente.send(new s3.HeadObjectCommand(objeto));
    } catch (e) {
      if (noExiste(e)) return null;
      throw e;
    }
    const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
    return getSignedUrl(
      cliente,
      new s3.GetObjectCommand({
        ...objeto,
        ResponseContentType: archivo.tipoMime,
        ResponseContentDisposition: `inline; filename*=UTF-8''${encodeURIComponent(archivo.nombre)}`,
        ResponseCacheControl: 'private, no-store',
      }),
      { expiresIn: SEGUNDOS_URL_FIRMADA },
    );
  }
}
