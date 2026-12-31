import { randomUUID } from 'node:crypto';

/**
 * API de bots de Telegram (gratis, sin contrato ni aprobación previa). El token va en la
 * dirección de cada petición: por eso ningún error de aquí lleva la URL ni la causa original.
 */

const BASE = 'https://api.telegram.org';
const TIEMPO_MS = 15_000;
/** Telegram espera hasta este tiempo a que llegue algo; así se pregunta una vez por minuto. */
const ESPERA_SEGUNDOS = 50;
/** Novedades que interesan; las demás ni se piden. */
const TIPOS = ['message', 'edited_message', 'message_reaction', 'my_chat_member'];

export interface UsuarioTelegram {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface ArchivoTelegram {
  file_id: string;
  file_size?: number;
  mime_type?: string;
  duration?: number;
  file_name?: string;
}

export interface MensajeTelegram {
  message_id: number;
  date: number;
  chat: { id: number; type: string };
  from?: UsuarioTelegram;
  text?: string;
  caption?: string;
  photo?: ArchivoTelegram[];
  voice?: ArchivoTelegram;
  audio?: ArchivoTelegram;
  video?: ArchivoTelegram;
  video_note?: ArchivoTelegram;
  document?: ArchivoTelegram;
  sticker?: ArchivoTelegram & { emoji?: string; is_animated?: boolean; is_video?: boolean };
  contact?: { phone_number: string; user_id?: number };
  location?: unknown;
  reply_to_message?: { message_id: number };
}

export interface NovedadTelegram {
  update_id: number;
  message?: MensajeTelegram;
  edited_message?: MensajeTelegram;
  message_reaction?: {
    chat: { id: number; type: string };
    message_id: number;
    user?: UsuarioTelegram;
    new_reaction: { type: string; emoji?: string }[];
  };
  my_chat_member?: {
    chat: { id: number; type: string };
    new_chat_member: { status: string };
  };
}

export class ErrorTelegram extends Error {
  constructor(
    mensaje: string,
    /** Código de Telegram (401 token inválido, 403 bloqueado, 409 otro lector, 429 límite). */
    readonly codigo: number | null = null,
    readonly esperarSegundos: number | null = null,
  ) {
    super(mensaje);
  }
}

type Pedir = (url: string, opciones: RequestInit) => Promise<Response>;

const TRADUCCIONES: [RegExp, string][] = [
  [/bot was blocked|user is deactivated/i, 'La persona bloqueó al bot o cerró su Telegram.'],
  [/chat not found|initiate conversation/i, 'Esa persona todavía no ha abierto el bot.'],
  [/REACTION_INVALID/i, 'Telegram no admite esa reacción. Prueba con 👍 o ❤.'],
  [/message can't be deleted/i, 'Telegram solo deja borrar mensajes de las últimas 48 horas.'],
];

function explicar(codigo: number, descripcion: string): string {
  if (codigo === 401 || codigo === 404) return 'Telegram no reconoce el token del bot.';
  if (codigo === 409) {
    return 'Otro programa está usando este mismo bot. Ciérralo o crea un bot nuevo.';
  }
  const conocida = TRADUCCIONES.find(([r]) => r.test(descripcion))?.[1];
  return conocida ?? `Telegram rechazó la petición (${codigo}): ${descripcion}`.slice(0, 300);
}

export class TelegramApi {
  constructor(
    private readonly token: string,
    private readonly pedir: Pedir = (url, opciones) => globalThis.fetch(url, opciones),
  ) {}

  private async llamar<T>(
    metodo: string,
    cuerpo: Record<string, unknown> | FormData = {},
    opciones: { tiempoMs?: number; corte?: AbortSignal } = {},
  ): Promise<T> {
    const tiempo = AbortSignal.timeout(opciones.tiempoMs ?? TIEMPO_MS);
    const formulario = cuerpo instanceof FormData;
    let respuesta: Response;
    try {
      respuesta = await this.pedir(`${BASE}/bot${this.token}/${metodo}`, {
        method: 'POST',
        ...(formulario ? {} : { headers: { 'content-type': 'application/json' } }),
        body: formulario ? cuerpo : JSON.stringify(cuerpo),
        redirect: 'error',
        signal: opciones.corte ? AbortSignal.any([tiempo, opciones.corte]) : tiempo,
      });
    } catch {
      throw new ErrorTelegram(
        tiempo.aborted ? 'Telegram no respondió a tiempo.' : 'No se pudo conectar con Telegram.',
      );
    }
    const datos = (await respuesta.json().catch(() => null)) as {
      ok?: boolean;
      result?: T;
      description?: string;
      error_code?: number;
      parameters?: { retry_after?: number };
    } | null;
    if (!datos?.ok) {
      const codigo = datos?.error_code ?? respuesta.status;
      throw new ErrorTelegram(
        explicar(codigo, datos?.description ?? 'sin detalle'),
        codigo,
        datos?.parameters?.retry_after ?? null,
      );
    }
    return datos.result as T;
  }

  yo(): Promise<UsuarioTelegram> {
    return this.llamar('getMe');
  }

  /** Deja de avisar a una dirección externa: con webhook puesto no se puede preguntar. */
  async preparar(): Promise<void> {
    await this.llamar('deleteWebhook', { drop_pending_updates: false });
    await this.llamar('setMyCommands', {
      commands: [
        { command: 'start', description: 'Vincular tu cuenta' },
        { command: 'salir', description: 'Dejar de recibir avisos' },
        { command: 'ayuda', description: 'Qué puedes hacer aquí' },
      ],
    });
  }

  novedades(desde: number | null, corte: AbortSignal): Promise<NovedadTelegram[]> {
    return this.llamar(
      'getUpdates',
      {
        timeout: ESPERA_SEGUNDOS,
        allowed_updates: TIPOS,
        ...(desde === null ? {} : { offset: desde }),
      },
      { tiempoMs: (ESPERA_SEGUNDOS + 15) * 1000, corte },
    );
  }

  enviarTexto(m: {
    chatId: string;
    texto: string;
    responderA?: number;
    negritas?: { offset: number; length: number }[];
    teclado?: Record<string, unknown>;
  }): Promise<{ message_id: number }> {
    return this.llamar('sendMessage', {
      chat_id: m.chatId,
      text: m.texto,
      link_preview_options: { is_disabled: true },
      ...(m.negritas?.length ? { entities: m.negritas.map((n) => ({ type: 'bold', ...n })) } : {}),
      ...(m.responderA
        ? { reply_parameters: { message_id: m.responderA, allow_sending_without_reply: true } }
        : {}),
      ...(m.teclado ? { reply_markup: m.teclado } : {}),
    });
  }

  enviarArchivo(m: {
    chatId: string;
    tipo: 'imagen' | 'audio';
    contenido: Buffer;
    mime: string;
    texto?: string;
    segundos?: number;
    responderA?: number;
  }): Promise<{ message_id: number }> {
    const f = new FormData();
    f.set('chat_id', m.chatId);
    if (m.texto) f.set('caption', m.texto);
    if (m.segundos) f.set('duration', String(m.segundos));
    if (m.responderA) {
      f.set(
        'reply_parameters',
        JSON.stringify({ message_id: m.responderA, allow_sending_without_reply: true }),
      );
    }
    const archivo = new Blob([new Uint8Array(m.contenido)], { type: m.mime });
    const nombre = `${randomUUID()}.${m.tipo === 'imagen' ? 'jpg' : 'ogg'}`;
    f.set(m.tipo === 'imagen' ? 'photo' : 'voice', archivo, nombre);
    return this.llamar(m.tipo === 'imagen' ? 'sendPhoto' : 'sendVoice', f, { tiempoMs: 60_000 });
  }

  async reaccionar(chatId: string, mensajeId: number, emoji: string): Promise<void> {
    await this.llamar('setMessageReaction', {
      chat_id: chatId,
      message_id: mensajeId,
      // Telegram guarda el corazón sin el selector de color (U+FE0F).
      reaction: emoji ? [{ type: 'emoji', emoji: emoji.replace(/\uFE0F/g, '') }] : [],
    });
  }

  async eliminar(chatId: string, mensajeId: number): Promise<void> {
    await this.llamar('deleteMessage', { chat_id: chatId, message_id: mensajeId });
  }

  async escribiendo(chatId: string, grabando: boolean): Promise<void> {
    await this.llamar('sendChatAction', {
      chat_id: chatId,
      action: grabando ? 'record_voice' : 'typing',
    });
  }

  async bajar(archivoId: string, maxBytes: number): Promise<Buffer> {
    const a = await this.llamar<{ file_path?: string; file_size?: number }>('getFile', {
      file_id: archivoId,
    });
    if (!a.file_path || (a.file_size ?? 0) > maxBytes) {
      throw new ErrorTelegram('El archivo es demasiado pesado.');
    }
    let respuesta: Response;
    try {
      respuesta = await this.pedir(`${BASE}/file/bot${this.token}/${a.file_path}`, {
        redirect: 'error',
        signal: AbortSignal.timeout(60_000),
      });
      if (!respuesta.ok) throw new Error();
      return Buffer.from(await respuesta.arrayBuffer());
    } catch {
      throw new ErrorTelegram('No se pudo bajar el archivo de Telegram.');
    }
  }
}

/** Quita los asteriscos de «*negrita*» (formato de WhatsApp) y dice dónde van las negritas. */
export function negritasDeTelegram(texto: string): {
  texto: string;
  negritas: { offset: number; length: number }[];
} {
  const negritas: { offset: number; length: number }[] = [];
  let salida = '';
  let desde = 0;
  for (const m of texto.matchAll(/(?<=^|\s)\*(\S(?:[^*\n]*\S)?)\*(?=$|[\s.,;:!?])/gm)) {
    salida += texto.slice(desde, m.index);
    negritas.push({ offset: salida.length, length: m[1]!.length });
    salida += m[1]!;
    desde = m.index + m[0].length;
  }
  return { texto: salida + texto.slice(desde), negritas };
}
