import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient, VinculoTelegram } from '@nv/db';
import {
  enlaceBotTelegram,
  type EnlaceVinculoTelegram,
  type EstadoVinculoTelegram,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import type { InfoCliente } from '../comun/contexto.js';
import { sha256, tokenAleatorio } from '../comun/cripto.js';
import { ErrorApp } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import { TelegramBotService } from './telegram-bot.service.js';
import { direccionTelegram } from './telegram-chats.js';

/** De quién es un Telegram: un cliente o un revendedor. */
export type DuenoTelegram = { clienteId: string } | { revendedorId: string };

export interface ChatTelegram {
  chatId: bigint;
  usuario: string | null;
  nombre: string | null;
}

const HORA_MS = 3600_000;
/** El que pide la propia persona se usa enseguida; el que manda el equipo tiene que esperar a que lo abra. */
export const HORAS_ENLACE = { propio: 1, equipo: 7 * 24 } as const;

/** A quién pertenece cada chat de Telegram. Vincularlo es el permiso para escribirle. */
@Injectable()
export class TelegramVinculosService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(TelegramBotService) private readonly bot: TelegramBotService,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
  ) {}

  async revendedorDe(usuarioId: string): Promise<{ revendedorId: string }> {
    const r = await this.prisma.revendedor.findUnique({
      where: { usuarioId },
      select: { id: true, estado: true },
    });
    if (r?.estado !== 'aprobado') {
      throw new ErrorApp(403, 'REVENDEDOR_NO_APROBADO', 'Tu cuenta de revendedor no está activa.');
    }
    return { revendedorId: r.id };
  }

  async exigirCliente(id: string): Promise<void> {
    if (!(await this.prisma.cliente.count({ where: { id } }))) {
      throw new ErrorApp(404, 'NO_ENCONTRADO', 'Ese cliente no existe.');
    }
  }

  async estado(dueno: DuenoTelegram): Promise<EstadoVinculoTelegram> {
    const [ajustes, v] = await Promise.all([
      this.bot.ajustes(),
      this.prisma.vinculoTelegram.findFirst({ where: dueno }),
    ]);
    return {
      disponible: ajustes !== null,
      avisosActivos: ajustes?.activo ?? false,
      vinculo: v
        ? {
            usuario: v.usuario,
            nombre: v.nombre,
            bloqueado: v.bloqueadoEn !== null,
            desde: (v.vinculadoEn ?? v.creadoEn).toISOString(),
          }
        : null,
    };
  }

  /** Enlace de un solo uso: quien lo abre en Telegram queda vinculado. */
  async crearEnlace(
    dueno: DuenoTelegram,
    por: 'propio' | 'equipo',
    actor: { id: string; cliente: InfoCliente },
  ): Promise<EnlaceVinculoTelegram> {
    const ajustes = await this.bot.ajustes();
    if (!ajustes) {
      throw new ErrorApp(409, 'TELEGRAM_SIN_CONECTAR', 'Telegram todavía no está disponible.');
    }
    const token = tokenAleatorio();
    const ahora = Date.now();
    const caducaEn = new Date(ahora + HORAS_ENLACE[por] * HORA_MS);
    await this.prisma.$transaction(async (tx) => {
      await tx.enlaceTelegram.deleteMany({ where: { caducaEn: { lt: new Date(ahora) } } });
      await tx.enlaceTelegram.create({ data: { huella: sha256(token), ...dueno, caducaEn } });
      await this.auditoria.registrar(
        {
          actorId: actor.id,
          accion: 'telegram.enlace_creado',
          ...this.entidad(dueno),
          despues: { caducaEn: caducaEn.toISOString() },
          cliente: actor.cliente,
        },
        tx,
      );
    });
    return { url: enlaceBotTelegram(ajustes.botUsuario, token), caducaEn: caducaEn.toISOString() };
  }

  /** Nulo si el enlace no existe, venció o ya se usó. */
  async canjear(token: string, chat: ChatTelegram): Promise<{ nombre: string } | null> {
    return this.prisma.$transaction(async (tx) => {
      const huella = sha256(token);
      const ahora = new Date();
      const { count } = await tx.enlaceTelegram.updateMany({
        where: { huella, usadoEn: null, caducaEn: { gt: ahora } },
        data: { usadoEn: ahora },
      });
      if (!count) return null;
      const e = await tx.enlaceTelegram.findUniqueOrThrow({ where: { huella } });
      const dueno: DuenoTelegram = e.clienteId
        ? { clienteId: e.clienteId }
        : { revendedorId: e.revendedorId! };
      await this.vincular(tx, dueno, chat, 'enlace');
      return { nombre: await this.nombreDe(tx, dueno) };
    });
  }

  /**
   * Con el número que Telegram ya verificó: vincula si es de un solo cliente activo o de un
   * solo revendedor. «varias» lo resuelve una persona.
   */
  async porTelefono(
    telefono: string,
    chat: ChatTelegram,
  ): Promise<{ nombre: string } | 'ninguna' | 'varias'> {
    const d = telefono.replace(/\D/g, '');
    if (d.length < 8) return 'ninguna';
    // Muchos números de Venezuela se anotaron sin código de país (0414… o 414…).
    const formas = d.startsWith('58') ? [d, `0${d.slice(2)}`, d.slice(2)] : [d];
    return this.prisma.$transaction(async (tx) => {
      const clientes = await tx.$queryRaw<{ id: string }[]>`
        SELECT DISTINCT c.id FROM clientes c JOIN contactos_cliente k ON k.cliente_id = c.id
        WHERE c.estado = 'activo' AND k.tipo IN ('whatsapp', 'telefono')
          AND regexp_replace(k.valor, '\\D', '', 'g') = ANY(${formas}) LIMIT 2`;
      const revendedores = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM revendedores
        WHERE estado = 'aprobado' AND telefono IS NOT NULL
          AND regexp_replace(telefono, '\\D', '', 'g') = ANY(${formas}) LIMIT 2`;
      const duenos: DuenoTelegram[] = [
        ...(revendedores.length === 1 ? [{ revendedorId: revendedores[0]!.id }] : []),
        ...(clientes.length === 1 ? [{ clienteId: clientes[0]!.id }] : []),
      ];
      if (!duenos.length) return clientes.length + revendedores.length ? 'varias' : 'ninguna';
      for (const dueno of duenos) await this.vincular(tx, dueno, chat, 'telefono');
      return { nombre: await this.nombreDe(tx, duenos.at(-1)!) };
    });
  }

  private async vincular(
    tx: Prisma.TransactionClient,
    dueno: DuenoTelegram,
    chat: ChatTelegram,
    como: 'enlace' | 'telefono',
  ): Promise<void> {
    const suelto = 'clienteId' in dueno ? { clienteId: null } : { revendedorId: null };
    // Cada persona tiene un solo Telegram: el nuevo reemplaza al anterior.
    await tx.vinculoTelegram.updateMany({
      where: { ...dueno, chatId: { not: chat.chatId } },
      data: suelto,
    });
    const datos = { ...dueno, usuario: chat.usuario, nombre: chat.nombre, bloqueadoEn: null };
    await tx.vinculoTelegram.upsert({
      where: { chatId: chat.chatId },
      create: { chatId: chat.chatId, ...datos, vinculadoEn: new Date() },
      update: { ...datos, vinculadoEn: new Date() },
    });
    if ('clienteId' in dueno) {
      await tx.conversacionWhatsApp.updateMany({
        where: { telefono: direccionTelegram(chat.chatId) },
        data: { clienteId: dueno.clienteId },
      });
    }
    await this.auditoria.registrar(
      {
        actorTipo: 'sistema',
        accion: 'telegram.vinculado',
        ...this.entidad(dueno),
        despues: { como, usuario: chat.usuario },
      },
      tx,
    );
  }

  /** Lo pide la persona o el equipo desde la web. */
  async desvincular(
    dueno: DuenoTelegram,
    actor: { id: string; cliente: InfoCliente },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const suelto = 'clienteId' in dueno ? { clienteId: null } : { revendedorId: null };
      const { count } = await tx.vinculoTelegram.updateMany({ where: dueno, data: suelto });
      // Un enlace pendiente volvería a vincular a quien acaba de salir.
      await tx.enlaceTelegram.deleteMany({ where: dueno });
      if (!count) return;
      await this.auditoria.registrar(
        {
          actorId: actor.id,
          accion: 'telegram.desvinculado',
          ...this.entidad(dueno),
          cliente: actor.cliente,
        },
        tx,
      );
    });
  }

  /** «/salir» en el propio Telegram. Devuelve si había algo vinculado. */
  async salir(chatId: bigint): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const v = await tx.vinculoTelegram.findUnique({ where: { chatId } });
      const duenos: DuenoTelegram[] = [
        ...(v?.clienteId ? [{ clienteId: v.clienteId }] : []),
        ...(v?.revendedorId ? [{ revendedorId: v.revendedorId }] : []),
      ];
      if (!duenos.length) return false;
      await tx.vinculoTelegram.update({
        where: { chatId },
        data: { clienteId: null, revendedorId: null, vinculadoEn: null },
      });
      for (const dueno of duenos) {
        await tx.enlaceTelegram.deleteMany({ where: dueno });
        await this.auditoria.registrar(
          {
            actorTipo: 'sistema',
            accion: 'telegram.desvinculado',
            ...this.entidad(dueno),
            despues: { como: 'salir' },
          },
          tx,
        );
      }
      return true;
    });
  }

  /** Anota quién escribe. `nuevo`: es la primera vez que se le ve. */
  async anotar(chat: ChatTelegram): Promise<{ vinculo: VinculoTelegram; nuevo: boolean }> {
    const { chatId, usuario, nombre } = chat;
    const antes = await this.prisma.vinculoTelegram.findUnique({ where: { chatId } });
    const vinculo = await this.prisma.vinculoTelegram.upsert({
      where: { chatId },
      create: { chatId, usuario, nombre },
      update: { usuario, nombre, bloqueadoEn: null },
    });
    return { vinculo, nuevo: antes === null };
  }

  async bloqueo(chatId: bigint, bloqueado: boolean): Promise<void> {
    await this.prisma.vinculoTelegram.updateMany({
      where: { chatId },
      data: { bloqueadoEn: bloqueado ? new Date() : null },
    });
  }

  private async nombreDe(tx: Prisma.TransactionClient, d: DuenoTelegram): Promise<string> {
    const nombre =
      'clienteId' in d
        ? (await tx.cliente.findUniqueOrThrow({ where: { id: d.clienteId } })).nombre
        : (await tx.revendedor.findUniqueOrThrow({ where: { id: d.revendedorId } }))
            .nombreComercial;
    return nombre.trim();
  }

  private entidad(d: DuenoTelegram): { entidad: string; entidadId: string } {
    return 'clienteId' in d
      ? { entidad: 'cliente', entidadId: d.clienteId }
      : { entidad: 'revendedor', entidadId: d.revendedorId };
  }
}
