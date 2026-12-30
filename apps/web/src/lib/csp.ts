/**
 * Política de contenido (CSP): todo sale de la propia web (fuentes, imágenes y la API en
 * /api). Next.js escribe scripts en línea para hidratar cada página; en vez de permitirlos
 * todos, cada respuesta lleva un número de un solo uso (nonce) y solo corren los que lo
 * tienen: Next.js lo lee de la cabecera de la petición (la pone src/proxy.ts) y lo aplica a
 * los suyos. Por eso todas las páginas se generan en cada visita (ver app/layout.tsx).
 *
 * Los estilos en línea siguen permitidos: React los usa en atributos `style`, que no
 * admiten nonce, y no pueden ejecutar código.
 *
 * Sin nonce (archivos estáticos y /api) no se permite ningún script en línea.
 */
export function politicaContenido(nonce?: string): string {
  // El modo de desarrollo además necesita eval y el websocket de recarga.
  const desarrollo = process.env.NODE_ENV === 'development';
  return [
    "default-src 'self'",
    `script-src 'self'${nonce ? ` 'nonce-${nonce}'` : ''}${desarrollo ? " 'unsafe-eval'" : ''}`,
    // Ningún atributo onclick/onerror escrito en el HTML se ejecuta.
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    // data: para el código QR de la verificación en dos pasos; blob: para la vista previa
    // de un comprobante o una imagen antes de subirlos.
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${desarrollo ? ' ws: wss:' : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Solo la propia tienda puede mostrarse dentro de otra página suya (la vista previa del editor).
    "frame-ancestors 'self'",
  ].join('; ');
}

/** Cabecera interna con el nonce, para los scripts en línea que escribe la propia web. */
export const CABECERA_NONCE = 'x-nonce';
