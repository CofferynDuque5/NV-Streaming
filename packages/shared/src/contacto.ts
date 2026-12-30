/** Enlace para abrir un chat de WhatsApp con el número (y un texto opcional). */
export function enlaceWhatsapp(numero: string, texto?: string): string {
  return `https://wa.me/${numero}${texto ? `?text=${encodeURIComponent(texto)}` : ''}`;
}
