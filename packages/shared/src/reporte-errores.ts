/**
 * Reporte de errores opcional, compatible con Sentry (plan Developer gratuito) y GlitchTip.
 * Sin SDK: aquí se arma el «sobre» del protocolo y la API y la web lo envían con `fetch`.
 * Solo existe si hay SENTRY_DSN. No lleva cuerpos, cabeceras, cookies, IP ni datos de la
 * persona, y los textos pasan por `limpiarTextoError`.
 */

/** https://CLAVE@servidor/ruta/PROYECTO */
const DSN =
  /^(https?):\/\/([A-Za-z0-9]+)(?::[A-Za-z0-9]+)?@([A-Za-z0-9.-]+(?::\d+)?)((?:\/[\w-]+)*)\/(\d+)\/?$/;

export const esDsnValido = (dsn: string): boolean => DSN.test(dsn);

export interface ErrorReportable {
  nombre: string;
  mensaje: string;
  /** Pila de V8 (`error.stack`). */
  pila?: string | undefined;
}

export interface ContextoReporte {
  /** Parte del sistema: "api", "trabajador", "web" o "navegador". */
  parte: string;
  entorno: string;
  /** Ruta sin parámetros. */
  ruta?: string | undefined;
  /** UUID que enlaza con los registros del servidor. */
  idPeticion?: string | undefined;
}

export interface SobreReporte {
  url: string;
  cabeceras: Record<string, string>;
  cuerpo: string;
}

/**
 * Quita de un mensaje lo que pueda ser de un cliente: correos, textos entre comillas,
 * números de 4 cifras o más y cadenas largas (tokens, claves).
 */
export function limpiarTextoError(texto: string, maximo = 300): string {
  return texto
    .slice(0, 4000)
    .replace(/[^\s@"'`<>]+@[^\s@"'`<>]+/g, '[correo]')
    .replace(/"[^"\n]*"|`[^`\n]*`|«[^»\n]*»|'[^'\n]*'/g, '[texto]')
    .replace(/[A-Za-z0-9+/_=-]{24,}/g, '[cadena]')
    .replace(/(?<!\w)\d[\d .-]{2,}\d/g, '[número]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maximo);
}

/** Ruta sin parámetros ni identificadores: agrupa y no revela de quién es. */
export const limpiarRutaError = (ruta: string): string =>
  (ruta.split(/[?#]/)[0] ?? '')
    .split('/')
    .map((s) => (/^[a-z][a-z-]{0,39}$/i.test(s) || !s ? s : ':id'))
    .join('/')
    .slice(0, 200);

const MARCO = /^\s*at (?:(.+?) \()?(?:file:\/\/)?(.+?):(\d+):(\d+)\)?$/;

/** Líneas de la pila, de la más antigua a la más reciente como pide el protocolo. */
function marcos(pila: string | undefined) {
  return (pila ?? '')
    .split('\n')
    .flatMap((linea) => {
      const m = MARCO.exec(linea.slice(0, 500));
      if (!m) return [];
      const archivo = (m[2] ?? '').split(/[?#]/)[0] ?? '';
      return [
        {
          function: (m[1] ?? '?').slice(0, 120),
          filename: archivo.slice(0, 200),
          lineno: Number(m[3]),
          colno: Number(m[4]),
          in_app: !archivo.includes('node_modules') && !archivo.startsWith('node:'),
        },
      ];
    })
    .slice(0, 30)
    .reverse();
}

/** `null` si el DSN no es válido. `id` y `ahora` los pone quien llama (UUID y fecha actual). */
export function crearSobre(
  dsn: string,
  error: ErrorReportable,
  contexto: ContextoReporte,
  id: string,
  ahora: Date,
): SobreReporte | null {
  const m = DSN.exec(dsn);
  if (!m) return null;
  const [, protocolo, clave, servidor, prefijo, proyecto] = m;
  const evento = {
    event_id: id.replace(/-/g, ''),
    timestamp: ahora.toISOString(),
    platform: contexto.parte === 'navegador' ? 'javascript' : 'node',
    level: 'error',
    environment: contexto.entorno,
    transaction: contexto.ruta ? limpiarRutaError(contexto.ruta) : undefined,
    tags: { parte: contexto.parte, id_peticion: contexto.idPeticion },
    exception: {
      values: [
        {
          type: error.nombre.replace(/[^\w.-]/g, '').slice(0, 60) || 'Error',
          value: limpiarTextoError(error.mensaje),
          stacktrace: { frames: marcos(error.pila) },
        },
      ],
    },
  };
  return {
    url: `${protocolo}://${servidor}${prefijo}/api/${proyecto}/envelope/`,
    cabeceras: {
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=nv-streaming/1.0, sentry_key=${clave}`,
    },
    cuerpo: [
      JSON.stringify({ event_id: evento.event_id, sent_at: evento.timestamp }),
      JSON.stringify({ type: 'event' }),
      JSON.stringify(evento),
    ].join('\n'),
  };
}

/** Tope de reportes por minuto: un fallo en bucle no agota el cupo gratuito. */
export function crearTope(maximo: number, ventanaMs = 60_000): (ahora: number) => boolean {
  let desde = 0;
  let cuenta = 0;
  return (ahora) => {
    if (ahora - desde >= ventanaMs) {
      desde = ahora;
      cuenta = 0;
    }
    cuenta += 1;
    return cuenta <= maximo;
  };
}
