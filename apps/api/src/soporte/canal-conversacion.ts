/** Lo necesario para citar o reaccionar a un mensaje ya guardado. */
export interface MensajeRef {
  waId: string;
  deMi: boolean;
  texto?: string;
}

/** Un archivo que se envía desde el panel. */
export interface MedioSaliente {
  cita?: MensajeRef;
  tipo: 'imagen' | 'audio';
  contenido: Buffer;
  mime: string;
  texto?: string;
  segundos?: number;
}

/**
 * Por dónde sale lo que el equipo escribe en la bandeja: el número de WhatsApp vinculado con
 * QR o el bot de Telegram. `destino` es lo guardado en la conversación (teléfono o «tg:…»).
 */
export interface CanalConversacion {
  readonly conectado: boolean;
  enviarTexto(destino: string, texto: string, cita?: MensajeRef): Promise<{ referencia: string }>;
  enviarMedio(destino: string, m: MedioSaliente): Promise<{ referencia: string }>;
  /** Un emoji vacío quita la reacción. */
  reaccionar(destino: string, m: MensajeRef, emoji: string): Promise<void>;
  eliminarParaTodos(destino: string, id: string): Promise<void>;
  escribiendo(destino: string, grabando?: boolean): Promise<void>;
  bajarMedio(ref: string): Promise<Buffer>;
}
