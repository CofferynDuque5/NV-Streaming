import { Inject, Injectable, Logger } from '@nestjs/common';
import { normalizarCodigo } from '@nv/shared';
import { Prisma, type PrismaClient } from '@nv/db';
import { CONTEXTO_TOTP } from '../auth/dos-pasos.service.js';
import { contextoSalidaWhatsApp } from '../avisos/salidas-whatsapp.js';
import { contextoClaveBuzon, contextoUsuarioBuzon } from '../codigos/codigos.service.js';
import { Cifrador } from '../comun/cripto.js';
import {
  contextoDato,
  PREFIJO_CIFRADO,
  PREFIJO_PRIVADO,
  valoresDeDatos,
} from '../comun/datos-cliente.js';
import { PRISMA } from '../comun/tokens.js';
import {
  CONTEXTO_HUELLA_USUARIO,
  contextoClave,
  contextoClaveMiembro,
  contextoMiembro,
  contextoPin,
  contextoUsuario,
  huellaRepetidaGestor,
  normalizarUsuario,
} from '../cuentas/cuentas-comun.js';
import { CONTEXTO_TOKEN_TELEGRAM } from '../avisos/telegram-bot.service.js';
import { CONTEXTO_HUELLA_CODIGO, contextoCodigo } from '../entregas/adaptadores/codigos.js';
import { contextoEntrega } from '../entregas/datos.js';
import { contextoSecretoWebhook } from '../entregas/firma.js';
import { CONTEXTO_TOKEN } from '../pagos-en-linea/metodos-autorizados.service.js';

interface TablaCifrada {
  tabla: string;
  /** Columna de la clave primaria (se lee y compara como texto). */
  id: string;
  /** Columna cifrada → contexto con el que se cifró, a partir del id de la fila. */
  columnas: Record<string, (id: string) => string>;
}

/**
 * Todas las columnas que guardan valores de `Cifrador`. Al añadir una columna
 * cifrada nueva hay que sumarla aquí: el recuento final (que mira la base entera)
 * avisa si falta alguna, y la prueba de integración falla.
 */
export const TABLAS_CIFRADAS: TablaCifrada[] = [
  {
    tabla: 'usuarios',
    id: 'id',
    columnas: {
      totp_secreto: (id) => `${CONTEXTO_TOTP}:${id}`,
      totp_secreto_pendiente: (id) => `${CONTEXTO_TOTP}:${id}`,
    },
  },
  { tabla: 'proveedores', id: 'id', columnas: { secreto_webhook_cifrado: contextoSecretoWebhook } },
  {
    tabla: 'metodos_pago_autorizados',
    id: 'id',
    columnas: { token_cifrado: () => CONTEXTO_TOKEN },
  },
  { tabla: 'entregas', id: 'id', columnas: { datos_cifrados: contextoEntrega } },
  { tabla: 'codigos_inventario', id: 'id', columnas: { codigo_cifrado: contextoCodigo } },
  {
    tabla: 'cuentas_servicio',
    id: 'id',
    columnas: { usuario_cifrado: contextoUsuario, clave_cifrada: contextoClave },
  },
  {
    tabla: 'perfiles_cuenta',
    id: 'id',
    columnas: {
      pin_cifrado: contextoPin,
      usuario_miembro_cifrado: contextoMiembro,
      clave_miembro_cifrada: contextoClaveMiembro,
    },
  },
  {
    tabla: 'buzones_codigos',
    id: 'id',
    columnas: { usuario_cifrado: contextoUsuarioBuzon, clave_cifrada: contextoClaveBuzon },
  },
  {
    tabla: 'conectores_codigos',
    id: 'id',
    columnas: {
      usuario_cifrado: (id) => `conector:${id}:usuario`,
      clave_cifrada: (id) => `conector:${id}:clave`,
      sesion_cifrada: (id) => `conector:${id}:sesion`,
    },
  },
  {
    tabla: 'config_binance',
    id: 'id',
    columnas: {
      usuario_cifrado: () => 'binance:usuario',
      clave_cifrada: () => 'binance:clave',
      codigo_cifrado: () => 'binance:antiphishing',
    },
  },
  {
    tabla: 'config_paypal_correo',
    id: 'id',
    columnas: {
      usuario_cifrado: () => 'paypal-correo:usuario',
      clave_cifrada: () => 'paypal-correo:clave',
    },
  },
  { tabla: 'sesion_whatsapp', id: 'clave', columnas: { valor: (c) => `whatsapp-qr:${c}` } },
  {
    tabla: 'salidas_whatsapp',
    id: 'id',
    columnas: { cuerpo_cifrado: contextoSalidaWhatsApp },
  },
  {
    tabla: 'ajustes_telegram',
    id: 'id',
    columnas: { token_cifrado: () => CONTEXTO_TOKEN_TELEGRAM },
  },
  { tabla: 'mensajes_whatsapp', id: 'id', columnas: { medio_ref: () => 'whatsapp-medio' } },
  {
    tabla: 'tareas_robot',
    id: 'id',
    columnas: { datos_cifrados: (id) => `robot:${id}:datos` },
  },
  {
    tabla: 'sesiones_robot',
    id: 'cuenta_id',
    columnas: { sesion_cifrada: (id) => `robot:${id}:sesion` },
  },
  // Tablas del robot de Spotify retirado: se conservan, así que también se rotan.
  {
    tabla: 'revisiones_spotify',
    id: 'cuenta_id',
    columnas: { sesion_cifrada: (id) => `spotify:${id}:sesion` },
  },
  {
    tabla: 'acciones_spotify',
    id: 'id',
    columnas: { clave_nueva_cifrada: (id) => `spotify:${id}:clave_nueva` },
  },
  { tabla: 'config_spotify', id: 'id', columnas: { proxy_cifrado: () => 'spotify:proxy' } },
];

const LOTE = 500;

export interface ResultadoRotacion {
  /** Valores que se volvieron a cifrar, por tabla. */
  recifrados: Record<string, number>;
  /** Huellas recalculadas (cuentas y códigos de inventario). */
  huellas: number;
  /** Valores que siguen con una clave anterior, por «tabla.columna». Vacío = se puede retirar. */
  pendientes: Record<string, number>;
}

/**
 * Cambio de CLAVE_CIFRADO: vuelve a cifrar con la clave activa todo lo que siga con
 * una clave anterior y recalcula las huellas HMAC. Se ejecuta con la API y el
 * trabajador detenidos (infra/rotar-clave.sh): mientras dura, las huellas nuevas y
 * viejas conviven y buscar una cuenta por correo podría no encontrarla.
 * Se puede cortar y repetir: solo toca lo que falta.
 */
@Injectable()
export class RotacionCifradoService {
  private readonly logger = new Logger('RotacionCifrado');

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
  ) {}

  async rotar(): Promise<ResultadoRotacion> {
    // Las huellas van primero: para reconocerlas hace falta saber con qué clave se hicieron,
    // y eso lo dice el valor cifrado de su misma fila antes de volver a cifrarlo.
    const huellas = (await this.huellasCuentas()) + (await this.huellasCodigos());
    const recifrados: Record<string, number> = {};
    for (const t of TABLAS_CIFRADAS) {
      const n = await this.recifrarTabla(t);
      if (n > 0) recifrados[t.tabla] = n;
    }
    const datos = await this.recifrarDatosCliente();
    if (datos > 0) recifrados['suscripciones'] = datos;
    return { recifrados, huellas, pendientes: await this.pendientes() };
  }

  /** «c|v1.k1.…» → [«c|», «v1.k1.…»]: las entregas llevan una marca delante del valor. */
  private partir(valor: string): [string, string] {
    const corte = valor.indexOf('|');
    return [valor.slice(0, corte + 1), valor.slice(corte + 1)];
  }

  private async recifrarTabla(t: TablaCifrada): Promise<number> {
    const tabla = Prisma.raw(`"${t.tabla}"`);
    const id = Prisma.raw(`"${t.id}"`);
    let hechos = 0;
    for (const [nombre, contexto] of Object.entries(t.columnas)) {
      const columna = Prisma.raw(`"${nombre}"`);
      let desde = '';
      for (;;) {
        const filas = await this.prisma.$queryRaw<{ id: string; valor: string }[]>`
          SELECT ${id}::text AS id, ${columna} AS valor FROM ${tabla}
          WHERE ${columna} IS NOT NULL AND ${id}::text > ${desde}
          ORDER BY ${id}::text LIMIT ${LOTE}`;
        if (filas.length === 0) break;
        for (const f of filas) {
          const [marca, cifrado] = this.partir(f.valor);
          if (!cifrado.startsWith('v1.') || this.cifrador.esActual(cifrado)) continue;
          const nuevo = marca + this.cifrador.recifrar(cifrado, contexto(f.id));
          hechos += await this.prisma.$executeRaw`
            UPDATE ${tabla} SET ${columna} = ${nuevo}
            WHERE ${id}::text = ${f.id} AND ${columna} = ${f.valor}`;
        }
        desde = filas.at(-1)!.id;
      }
    }
    if (hechos > 0) this.logger.log(`${t.tabla}: ${hechos} valores.`);
    return hechos;
  }

  private async recifrarDatosCliente(): Promise<number> {
    let hechas = 0;
    let cursor: string | undefined;
    for (;;) {
      const filas = await this.prisma.suscripcion.findMany({
        where: { datosCliente: { not: Prisma.DbNull }, ...(cursor ? { id: { gt: cursor } } : {}) },
        select: { id: true, clienteId: true, datosCliente: true },
        orderBy: { id: 'asc' },
        take: LOTE,
      });
      if (filas.length === 0) return hechas;
      for (const s of filas) {
        const nuevos: Record<string, string> = {};
        for (const [clave, v] of Object.entries(valoresDeDatos(s.datosCliente))) {
          const prefijo = [PREFIJO_CIFRADO, PREFIJO_PRIVADO].find((p) => v.startsWith(p));
          const cifrado = prefijo ? v.slice(prefijo.length) : '';
          if (!prefijo || this.cifrador.esActual(cifrado)) continue;
          nuevos[clave] =
            prefijo + this.cifrador.recifrar(cifrado, contextoDato(s.clienteId, clave));
        }
        if (Object.keys(nuevos).length === 0) continue;
        const actuales = s.datosCliente as Prisma.JsonObject;
        const { count } = await this.prisma.suscripcion.updateMany({
          where: { id: s.id, datosCliente: { equals: actuales } },
          data: { datosCliente: { ...actuales, ...nuevos } },
        });
        hechas += count;
      }
      cursor = filas.at(-1)!.id;
    }
  }

  private async huellasCuentas(): Promise<number> {
    let hechas = 0;
    let cursor: string | undefined;
    for (;;) {
      const filas = await this.prisma.cuentaServicio.findMany({
        ...(cursor ? { where: { id: { gt: cursor } } } : {}),
        select: { id: true, usuarioCifrado: true, usuarioHuella: true },
        orderBy: { id: 'asc' },
        take: LOTE,
      });
      if (filas.length === 0) return hechas;
      const origenes = new Map(
        (
          await this.prisma.registroGestor.findMany({
            where: {
              tipo: 'cuenta',
              entidad: 'cuenta_servicio',
              entidadId: { in: filas.map((f) => f.id) },
            },
            select: { entidadId: true, origenId: true },
          })
        ).map((r) => [r.entidadId, r.origenId]),
      );
      for (const c of filas) {
        if (this.cifrador.esActual(c.usuarioCifrado)) continue;
        const usuario = this.cifrador.descifrar(c.usuarioCifrado, contextoUsuario(c.id));
        const anterior = c.usuarioCifrado.split('.')[1]!;
        const origen = origenes.get(c.id);
        // Las repetidas que trajo el importador del Gestor llevan una huella propia.
        const texto = [usuario, ...(origen ? [huellaRepetidaGestor(usuario, origen)] : [])].find(
          (x) =>
            this.cifrador.huella(normalizarUsuario(x), CONTEXTO_HUELLA_USUARIO, anterior) ===
            c.usuarioHuella,
        );
        const texto2 = texto ?? huellaRepetidaGestor(usuario, c.id);
        if (!texto) {
          this.logger.warn(
            `La cuenta ${c.id} tenía una huella que no cuadra; se le da una propia.`,
          );
        }
        await this.prisma.cuentaServicio.update({
          where: { id: c.id },
          data: {
            usuarioHuella: this.cifrador.huella(normalizarUsuario(texto2), CONTEXTO_HUELLA_USUARIO),
            usuarioCifrado: this.cifrador.recifrar(c.usuarioCifrado, contextoUsuario(c.id)),
          },
        });
        hechas += 1;
      }
      cursor = filas.at(-1)!.id;
    }
  }

  private async huellasCodigos(): Promise<number> {
    let hechas = 0;
    let cursor: string | undefined;
    for (;;) {
      const filas = await this.prisma.codigoInventario.findMany({
        ...(cursor ? { where: { id: { gt: cursor } } } : {}),
        select: { id: true, codigoCifrado: true },
        orderBy: { id: 'asc' },
        take: LOTE,
      });
      if (filas.length === 0) return hechas;
      for (const c of filas) {
        if (this.cifrador.esActual(c.codigoCifrado)) continue;
        const codigo = this.cifrador.descifrar(c.codigoCifrado, contextoCodigo(c.id));
        await this.prisma.codigoInventario.update({
          where: { id: c.id },
          data: {
            huella: this.cifrador.huella(normalizarCodigo(codigo), CONTEXTO_HUELLA_CODIGO),
            codigoCifrado: this.cifrador.recifrar(c.codigoCifrado, contextoCodigo(c.id)),
          },
        });
        hechas += 1;
      }
      cursor = filas.at(-1)!.id;
    }
  }

  /**
   * Busca en TODAS las columnas de texto y JSON de la base valores cifrados con una clave
   * que no es la activa. No depende de la lista de arriba: así se descubre lo que falte.
   */
  private async pendientes(): Promise<Record<string, number>> {
    const columnas = await this.prisma.$queryRaw<{ tabla: string; columna: string }[]>`
      SELECT c.table_name::text AS tabla, c.column_name::text AS columna
      FROM information_schema.columns c
      JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
        AND c.data_type IN ('text', 'character varying', 'json', 'jsonb')`;
    const activa = this.cifrador.cifrar('', 'prueba').split('.')[1]!;
    const restos: Record<string, number> = {};
    for (const { tabla, columna } of columnas) {
      const [fila] = await this.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ${Prisma.raw(`"${tabla}"`)}
        WHERE EXISTS (
          SELECT 1 FROM regexp_matches(
            ${Prisma.raw(`"${columna}"`)}::text,
            '(?:^|[|":])v1\\.([A-Za-z0-9_-]{1,16})\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{22}\\.', 'g') m
          WHERE m[1] <> ${activa})`;
      if (fila && fila.n > 0) restos[`${tabla}.${columna}`] = fila.n;
    }
    return restos;
  }
}
