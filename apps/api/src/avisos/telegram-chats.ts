/**
 * Identificadores de Telegram dentro de la bandeja, que comparte tablas con WhatsApp.
 * El prefijo evita que el id de un chat se confunda con un teléfono.
 */
const PREFIJO = 'tg:';

/** Lo que se guarda en `conversaciones_whatsapp.telefono` y como destino de un aviso. */
export const direccionTelegram = (chatId: bigint | number | string): string =>
  `${PREFIJO}${String(chatId)}`;

export const esDireccionTelegram = (v: string): boolean => v.startsWith(PREFIJO);

export const chatDeDireccion = (direccion: string): string => direccion.slice(PREFIJO.length);

/** Id único de un mensaje: en Telegram el número solo es único dentro de cada chat. */
export const idMensajeTelegram = (direccion: string, mensajeId: number): string =>
  `${direccion}:${mensajeId}`;

export const numeroDeMensaje = (id: string): number => Number(id.slice(id.lastIndexOf(':') + 1));

export const refArchivoTelegram = (archivoId: string): string => `${PREFIJO}${archivoId}`;
export const archivoDeRef = (ref: string): string => ref.slice(PREFIJO.length);
