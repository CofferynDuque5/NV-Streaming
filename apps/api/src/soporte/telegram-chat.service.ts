import { Inject, Injectable, Logger } from '@nestjs/common';
import type { VinculoTelegram } from '@nv/db';
import type { MensajeTelegram, NovedadTelegram, UsuarioTelegram } from '../avisos/telegram-api.js';
import { type ReceptorTelegram, TelegramBotService } from '../avisos/telegram-bot.service.js';
import {
  direccionTelegram,
  idMensajeTelegram,
  refArchivoTelegram,
} from '../avisos/telegram-chats.js';
import { type ChatTelegram, TelegramVinculosService } from '../avisos/telegram-vinculos.service.js';
import { ErrorApp } from '../comun/errores.js';
import { LimitesService } from '../limites/limites.service.js';
import { WhatsAppBandejaService } from './whatsapp-bandeja.service.js';

/** Cualquiera puede escribirle a un bot: tope por persona para que nadie llene la bandeja. */
const LIMITE_MENSAJES = { maximo: 30, ventanaSegundos: 60 };

const BOTON_TELEFONO = {
  keyboard: [[{ text: '📱 Compartir mi número', request_contact: true }]],
  resize_keyboard: true,
  one_time_keyboard: true,
};
const SIN_BOTON = { remove_keyboard: true };

const TEXTOS = {
  bienvenida:
    'Hola 👋 Soy el bot de NV Streaming. Para mandarte por aquí los avisos de tus servicios necesito saber quién eres: toca «Compartir mi número». También puedes escribir tu consulta y el equipo te responde.',
  yaVinculado:
    'Este Telegram ya está vinculado. Aquí te llegan los avisos de tus servicios. Escribe tu consulta cuando quieras, o /salir para dejar de recibirlos.',
  vinculado: (nombre: string) =>
    `Listo, ${nombre} ✅ Desde ahora los avisos de tus servicios te llegan por aquí. Si no los quieres, escribe /salir.`,
  enlaceMalo:
    'Ese enlace ya se usó o venció. Pide otro en «Ajustes» de tu cuenta, o toca «Compartir mi número».',
  numeroAjeno: 'Ese contacto no es el tuyo. Toca el botón «Compartir mi número».',
  numeroDesconocido:
    'No encontré ese número en nuestros clientes. Escribe aquí el correo con el que compraste y el equipo te ayuda.',
  numeroRepetido:
    'Ese número aparece en más de una cuenta. Escribe aquí tu nombre y correo, y el equipo lo revisa.',
  salida: 'Hecho: ya no te mando avisos por aquí. Para volver, escribe /start.',
  sinVinculo: 'No tienes avisos activos por aquí. Para recibirlos, escribe /start.',
  ayuda:
    'Por aquí te llegan los avisos de tus servicios y puedes escribirle al equipo.\n\n/start para vincular tu cuenta\n/salir para dejar de recibir avisos',
};

const nombreDe = (u: UsuarioTelegram | undefined): string | null =>
  [u?.first_name, u?.last_name].filter(Boolean).join(' ').trim().slice(0, 120) || null;

/** Tipo, texto y archivo de un mensaje, con los mismos nombres que usa la bandeja. */
export function leerMensajeTelegram(m: MensajeTelegram): {
  tipo: string;
  texto: string;
  medio: { ref: string; mime: string; segundos: number | null; tamano: number | null } | null;
} {
  if (m.text) return { tipo: 'text', texto: m.text.slice(0, 4096), medio: null };
  const con = (etiqueta: string, extra?: string) =>
    (extra?.trim() ? `${etiqueta}: ${extra.trim()}` : etiqueta).slice(0, 4096);
  const medio = (
    a: { file_id: string; mime_type?: string; duration?: number; file_size?: number },
    mime: string,
  ) => ({
    ref: refArchivoTelegram(a.file_id),
    mime: (a.mime_type ?? mime).slice(0, 100),
    segundos: a.duration ?? null,
    tamano: a.file_size ?? null,
  });
  // Llegan varios tamaños de la misma foto: el último es el más grande.
  const foto = m.photo?.at(-1);
  if (foto) {
    return { tipo: 'image', texto: con('📷 Imagen', m.caption), medio: medio(foto, 'image/jpeg') };
  }
  const audio = m.voice ?? m.audio;
  if (audio) {
    return {
      tipo: 'audio',
      texto: con('🎤 Nota de voz', m.caption),
      medio: medio(audio, 'audio/ogg'),
    };
  }
  const video = m.video ?? m.video_note;
  if (video) {
    return { tipo: 'video', texto: con('🎬 Video', m.caption), medio: medio(video, 'video/mp4') };
  }
  if (m.document) {
    return {
      tipo: 'document',
      texto: con('📄 Documento', m.caption ?? m.document.file_name),
      medio: medio(m.document, 'application/octet-stream'),
    };
  }
  if (m.sticker) {
    // Los animados no son una imagen que el panel pueda mostrar.
    const fijo = !m.sticker.is_animated && !m.sticker.is_video;
    return {
      tipo: fijo ? 'sticker' : 'text',
      texto: con('Sticker', m.sticker.emoji),
      medio: fijo ? medio(m.sticker, 'image/webp') : null,
    };
  }
  if (m.location) return { tipo: 'location', texto: '📍 Ubicación', medio: null };
  return { tipo: 'desconocido', texto: 'Mensaje que no se puede mostrar aquí', medio: null };
}

/**
 * Lo que llega al bot: vincular la cuenta, salir, y todo lo demás a la bandeja de Soporte,
 * donde el equipo responde igual que en WhatsApp. Solo atiende chats privados.
 */
@Injectable()
export class TelegramChatService implements ReceptorTelegram {
  private readonly logger = new Logger('Telegram');

  constructor(
    @Inject(TelegramBotService) private readonly bot: TelegramBotService,
    @Inject(TelegramVinculosService) private readonly vinculos: TelegramVinculosService,
    @Inject(WhatsAppBandejaService) private readonly bandeja: WhatsAppBandejaService,
    @Inject(LimitesService) private readonly limites: LimitesService,
  ) {
    this.bot.atender(this);
  }

  async recibir(n: NovedadTelegram): Promise<void> {
    if (n.my_chat_member?.chat.type === 'private') {
      const { chat, new_chat_member: yo } = n.my_chat_member;
      await this.vinculos.bloqueo(BigInt(chat.id), yo.status === 'kicked');
    } else if (n.message_reaction?.chat.type === 'private') {
      const r = n.message_reaction;
      await this.bandeja.cambio({
        tipo: 'reaccion',
        waId: idMensajeTelegram(direccionTelegram(r.chat.id), r.message_id),
        emoji: r.new_reaction.find((x) => x.emoji)?.emoji ?? null,
        deMi: false,
      });
    } else if (n.edited_message?.chat.type === 'private') {
      const m = n.edited_message;
      await this.bandeja.cambio({
        tipo: 'editado',
        waId: idMensajeTelegram(direccionTelegram(m.chat.id), m.message_id),
        texto: leerMensajeTelegram(m).texto,
        deMi: false,
      });
    } else if (n.message?.chat.type === 'private' && n.message.from) {
      await this.mensaje(n.message);
    }
  }

  private async mensaje(m: MensajeTelegram): Promise<void> {
    const chat: ChatTelegram = {
      chatId: BigInt(m.chat.id),
      usuario: m.from?.username?.slice(0, 64) ?? null,
      nombre: nombreDe(m.from),
    };
    try {
      await this.limites.consumir(`telegram:${m.chat.id}`, LIMITE_MENSAJES);
    } catch (e) {
      if (e instanceof ErrorApp && e.estado === 429) return;
      throw e;
    }
    const orden = /^\/([a-z]+)(?:@\w+)?(?:\s+(\S+))?\s*$/i.exec(m.text ?? '');
    if (orden && (await this.orden(orden[1]!.toLowerCase(), orden[2], chat))) return;
    if (m.contact) return this.contacto(m, chat);

    const { vinculo, nuevo } = await this.vinculos.anotar(chat);
    await this.guardar(m, chat, vinculo);
    if (nuevo) await this.decir(chat, TEXTOS.bienvenida, BOTON_TELEFONO);
  }

  /** `false` si no es una orden del bot: entonces es un mensaje para el equipo. */
  private async orden(
    orden: string,
    dato: string | undefined,
    chat: ChatTelegram,
  ): Promise<boolean> {
    switch (orden) {
      case 'start': {
        if (dato) {
          const r = await this.vinculos.canjear(dato, chat);
          if (r) await this.decir(chat, TEXTOS.vinculado(r.nombre), SIN_BOTON);
          else {
            await this.vinculos.anotar(chat);
            await this.decir(chat, TEXTOS.enlaceMalo, BOTON_TELEFONO);
          }
          return true;
        }
        const { vinculo } = await this.vinculos.anotar(chat);
        const suyo = vinculo.clienteId ?? vinculo.revendedorId;
        await this.decir(
          chat,
          suyo ? TEXTOS.yaVinculado : TEXTOS.bienvenida,
          suyo ? SIN_BOTON : BOTON_TELEFONO,
        );
        return true;
      }
      case 'salir':
      case 'stop': {
        const habia = await this.vinculos.salir(chat.chatId);
        await this.decir(chat, habia ? TEXTOS.salida : TEXTOS.sinVinculo, SIN_BOTON);
        return true;
      }
      case 'ayuda':
      case 'help':
        await this.decir(chat, TEXTOS.ayuda);
        return true;
      default:
        return false;
    }
  }

  /** Solo vale el número propio: un contacto ajeno reenviado vincularía la cuenta de otra persona. */
  private async contacto(m: MensajeTelegram, chat: ChatTelegram): Promise<void> {
    if (!m.contact || m.contact.user_id !== m.from?.id) {
      await this.decir(chat, TEXTOS.numeroAjeno, BOTON_TELEFONO);
      return;
    }
    const r = await this.vinculos.porTelefono(m.contact.phone_number, chat);
    if (typeof r === 'object') return this.decir(chat, TEXTOS.vinculado(r.nombre), SIN_BOTON);
    await this.vinculos.anotar(chat);
    await this.decir(
      chat,
      r === 'varias' ? TEXTOS.numeroRepetido : TEXTOS.numeroDesconocido,
      SIN_BOTON,
    );
  }

  private async guardar(
    m: MensajeTelegram,
    chat: ChatTelegram,
    vinculo: VinculoTelegram,
  ): Promise<void> {
    const telefono = direccionTelegram(chat.chatId);
    const { medio, ...contenido } = leerMensajeTelegram(m);
    await this.bandeja.entrante({
      canal: 'telegram',
      telefono,
      waId: idMensajeTelegram(telefono, m.message_id),
      ...contenido,
      fecha: new Date(Math.min(m.date * 1000, Date.now())),
      nombre: chat.nombre,
      clienteId: vinculo.clienteId,
      revendedorId: vinculo.revendedorId,
      medio,
      respuestaDeWaId: m.reply_to_message
        ? idMensajeTelegram(telefono, m.reply_to_message.message_id)
        : null,
    });
  }

  /** Respuesta del bot. Si no sale, no se repite todo lo ya guardado. */
  private async decir(
    chat: ChatTelegram,
    texto: string,
    teclado?: Record<string, unknown>,
  ): Promise<void> {
    await this.bot
      .enviarTexto(direccionTelegram(chat.chatId), texto, undefined, teclado ? { teclado } : {})
      .catch((e: Error) => this.logger.warn(`El bot no pudo contestar: ${e.message}`));
  }
}
