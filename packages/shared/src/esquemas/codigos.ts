import { z } from 'zod';
import { uuidSchema } from './comunes.js';

/** Minutos hacia atrás en que se buscan correos con códigos. */
export const MINUTOS_CODIGO = [15, 30, 60, 180, 720, 1440] as const;
export const MINUTOS_CODIGO_CLIENTE = 30;

/** Servidores IMAP conocidos para llenar el formulario más rápido. */
export const PROVEEDORES_IMAP = [
  {
    clave: 'gmail',
    nombre: 'Gmail',
    host: 'imap.gmail.com',
    puerto: 993,
    ayuda:
      'Gmail no acepta tu contraseña normal: activa la verificación en 2 pasos y crea una «contraseña de aplicación» en Cuenta de Google > Seguridad. Pega esa clave de 16 letras.',
  },
  {
    clave: 'hostinger',
    nombre: 'Hostinger',
    host: 'imap.hostinger.com',
    puerto: 993,
    ayuda: 'Usa el correo completo y la clave del buzón creado en hPanel > Correos.',
  },
  {
    clave: 'cpanel',
    nombre: 'cPanel / dominio propio',
    host: 'mail.tudominio.com',
    puerto: 993,
    ayuda: 'Cambia «tudominio.com» por tu dominio. Usa el correo completo y la clave del buzón.',
  },
  {
    clave: 'zoho',
    nombre: 'Zoho Mail',
    host: 'imap.zoho.com',
    puerto: 993,
    ayuda: 'Activa IMAP en Zoho Mail > Ajustes > Correo > Acceso IMAP.',
  },
  {
    clave: 'yahoo',
    nombre: 'Yahoo',
    host: 'imap.mail.yahoo.com',
    puerto: 993,
    ayuda: 'Crea una contraseña de aplicación en la seguridad de tu cuenta de Yahoo.',
  },
] as const;

/**
 * Asuntos sugeridos por servicio (se reconocen por el nombre). Son un punto de
 * partida: los asuntos cambian según el idioma de la cuenta y se pueden editar.
 */
export const ASUNTOS_SUGERIDOS: { patron: RegExp; asuntos: string[] }[] = [
  {
    patron: /netflix/i,
    asuntos: [
      'código de acceso temporal',
      'código de inicio de sesión',
      'Hogar con Netflix',
      'Netflix: tu código',
      'temporary access code',
      'sign-in code',
      'Netflix Household',
    ],
  },
  {
    patron: /disney/i,
    asuntos: ['código de acceso único', 'one-time passcode', 'código de verificación'],
  },
  {
    patron: /\b(max|hbo)\b/i,
    asuntos: ['código de verificación', 'código de acceso', 'verification code', 'Restablece'],
  },
  {
    patron: /prime|amazon/i,
    asuntos: ['código de verificación', 'Amazon: intento de inicio', 'verification code'],
  },
  {
    patron: /paramount/i,
    asuntos: ['código de verificación', 'verification code'],
  },
  {
    patron: /crunchyroll/i,
    asuntos: ['código', 'Crunchyroll'],
  },
  {
    patron: /vix/i,
    asuntos: ['código', 'ViX'],
  },
];

export function asuntosSugeridos(nombreServicio: string): string[] {
  return ASUNTOS_SUGERIDOS.find((s) => s.patron.test(nombreServicio))?.asuntos ?? [];
}

const hostSchema = z
  .string({ error: 'Escribe el servidor IMAP.' })
  .trim()
  .toLowerCase()
  .min(3, 'Escribe el servidor IMAP.')
  .max(120, 'Es demasiado largo.')
  .regex(
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/,
    'Escribe solo el servidor, por ejemplo imap.gmail.com.',
  );

const camposBuzon = {
  nombre: z
    .string({ error: 'Ponle un nombre.' })
    .trim()
    .min(1, 'Ponle un nombre.')
    .max(60, 'Máximo 60 caracteres.'),
  host: hostSchema,
  puerto: z.coerce.number().int().min(1, 'Puerto no válido.').max(65535, 'Puerto no válido.'),
  seguro: z.boolean(),
  usuario: z
    .string({ error: 'Escribe el correo del buzón.' })
    .trim()
    .min(3, 'Escribe el correo del buzón.')
    .max(254, 'Es demasiado largo.')
    .refine((v) => !/\s/.test(v), 'No puede tener espacios.'),
  clave: z
    .string({ error: 'Escribe la clave del buzón.' })
    .min(1, 'Escribe la clave del buzón.')
    .max(300, 'La clave es demasiado larga.'),
  carpeta: z.string().trim().min(1).max(120),
  activo: z.boolean(),
};

export const buzonSchema = z.object({
  ...camposBuzon,
  puerto: camposBuzon.puerto.default(993),
  seguro: camposBuzon.seguro.default(true),
  carpeta: camposBuzon.carpeta.default('INBOX'),
  activo: camposBuzon.activo.default(true),
});
export type BuzonEntrada = z.infer<typeof buzonSchema>;

export const actualizarBuzonSchema = z
  .object({
    ...camposBuzon,
    /** Vacío: se conserva la clave guardada. */
    clave: z
      .string()
      .max(300, 'La clave es demasiado larga.')
      .transform((v) => v || undefined)
      .optional(),
  })
  .partial()
  .refine((o) => Object.values(o).some((v) => v !== undefined), 'No hay cambios.');
export type ActualizarBuzonEntrada = z.infer<typeof actualizarBuzonSchema>;

export const asuntoCodigoSchema = z.object({
  servicioId: uuidSchema,
  asunto: z
    .string({ error: 'Escribe el asunto.' })
    .trim()
    .min(3, 'Escribe al menos 3 letras del asunto.')
    .max(160, 'Máximo 160 caracteres.'),
});
export type AsuntoCodigoEntrada = z.infer<typeof asuntoCodigoSchema>;

export const buscarCodigoSchema = z
  .object({
    /** Cuenta guardada: se busca por su correo (que nunca sale del servidor). */
    cuentaId: uuidSchema.optional(),
    /** O un correo escrito a mano. */
    correo: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .pipe(z.email({ error: 'Escribe un correo válido.' }))
      .optional(),
    /** Servicio cuyos asuntos filtran los correos. Con cuentaId se toma el de la cuenta. */
    servicioId: uuidSchema.optional(),
    minutos: z.coerce.number().int().min(5).max(1440).default(60),
  })
  .refine((o) => Boolean(o.cuentaId) !== Boolean(o.correo), {
    message: 'Elige una cuenta o escribe un correo.',
    path: ['correo'],
  });
export type BuscarCodigoEntrada = z.infer<typeof buscarCodigoSchema>;

// ── Conector con el panel de un proveedor (ikercuentas.com) ─────────────────

/**
 * Botones del panel del proveedor que se pulsan desde NV:
 * Netflix → code (inicio de sesión), code6 (verificación de 6 dígitos), link (restablecer clave);
 * Disney+ → sobre (códigos); HBO Max → sobre (acceso único) y hogar (estoy de viaje / actualizar Hogar).
 */
export const ACCIONES_PROVEEDOR = ['code', 'code6', 'link', 'sobre', 'hogar'] as const;
export type AccionProveedor = (typeof ACCIONES_PROVEEDOR)[number];

export const NOMBRE_ACCION_PROVEEDOR: Record<AccionProveedor, string> = {
  code: 'Código de inicio de sesión',
  code6: 'Código de verificación (6 dígitos)',
  link: 'Enlace para cambiar la contraseña',
  sobre: 'Código de acceso',
  hogar: 'Hogar / Estoy de viaje',
};

export type PlataformaProveedor = 'netflix' | 'disney' | 'hbo';

/** Plataforma del panel del proveedor según el nombre del servicio, o null si no tiene botones. */
export function plataformaProveedor(nombreServicio: string): PlataformaProveedor | null {
  const n = nombreServicio.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (/netflix/.test(n)) return 'netflix';
  if (/disney/.test(n)) return 'disney';
  if (/\bhbo\b|\bmax\b|hbomax/.test(n)) return 'hbo';
  return null;
}

export const ACCIONES_POR_PLATAFORMA: Record<PlataformaProveedor, AccionProveedor[]> = {
  netflix: ['code', 'code6', 'link'],
  disney: ['sobre'],
  hbo: ['sobre', 'hogar'],
};

export const accionProveedorSchema = z.enum(ACCIONES_PROVEEDOR, {
  error: 'Elige qué botón pulsar.',
});

export const conectorSchema = z.object({
  activo: z.boolean().default(false),
  urlBase: z
    .string({ error: 'Escribe la dirección del panel.' })
    .trim()
    .max(200)
    .pipe(z.url({ protocol: /^https$/, error: 'Usa una dirección https://' }))
    .transform((u) => u.replace(/\/+$/, '')),
  /** Vacío: se conserva el guardado. */
  usuario: z
    .string()
    .trim()
    .max(254)
    .transform((v) => v || undefined)
    .optional(),
  /** Vacía: se conserva la guardada. */
  clave: z
    .string()
    .max(300, 'La clave es demasiado larga.')
    .transform((v) => v || undefined)
    .optional(),
  marcaProveedor: z
    .string({ error: 'Escribe cómo aparece el proveedor en tus cuentas.' })
    .trim()
    .min(2, 'Mínimo 2 letras.')
    .max(60),
  buzonId: uuidSchema.nullable().default(null),
  carpetaAprobacion: z.string().trim().min(1, 'Escribe la carpeta.').max(120).default('INBOX'),
  remitenteAprobacion: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email({ error: 'Escribe un correo válido.' })),
  accionesCliente: z.array(accionProveedorSchema).max(ACCIONES_PROVEEDOR.length).default([]),
});
export type ConectorEntrada = z.infer<typeof conectorSchema>;

/** El equipo pulsa un botón del proveedor para una cuenta guardada o un correo escrito a mano. */
export const pedirProveedorSchema = z
  .object({
    cuentaId: uuidSchema.optional(),
    correo: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .pipe(z.email({ error: 'Escribe un correo válido.' }))
      .optional(),
    /** Con correo a mano: en qué pestaña del panel buscarlo. */
    plataforma: z.enum(['netflix', 'disney', 'hbo']).optional(),
    accion: accionProveedorSchema,
  })
  .refine((o) => Boolean(o.cuentaId) !== Boolean(o.correo), {
    message: 'Elige una cuenta o escribe un correo.',
    path: ['correo'],
  });
export type PedirProveedorEntrada = z.infer<typeof pedirProveedorSchema>;

export const pedirProveedorClienteSchema = z.object({ accion: accionProveedorSchema });

// ── Revisión automática de cuentas Spotify principales ──────────────────────

/** Dominio de las cuentas principales propias que revisa el robot de Spotify. */
export const DOMINIO_SPOTIFY_PREDETERMINADO = 'serviciosnat.com';

/** Sin cuentas: revisa todas las Spotify del dominio propio. */
export const revisarSpotifySchema = z.object({
  cuentaIds: z.array(uuidSchema).max(500).optional(),
});
export type RevisarSpotifyEntrada = z.infer<typeof revisarSpotifySchema>;

/**
 * Cookie «sp_dc» copiada del navegador donde la cuenta ya inició sesión. Se acepta
 * con o sin «sp_dc=» y comillas.
 */
export const pegarSesionSpotifySchema = z.object({
  spDc: z
    .string()
    .trim()
    .transform((v) =>
      v
        .replace(/^sp_dc\s*=\s*/i, '')
        .replace(/^["']|["';]+$/g, '')
        .trim(),
    )
    .pipe(
      z
        .string()
        .min(40, 'La cookie sp_dc es más larga. Cópiala completa.')
        .max(2000, 'Eso no parece la cookie sp_dc.')
        .regex(/^[A-Za-z0-9_-]+$/, 'Copia solo el valor de la cookie sp_dc.'),
    ),
});
export type PegarSesionSpotifyEntrada = z.infer<typeof pegarSesionSpotifySchema>;

/**
 * Proxy residencial del robot de Spotify, guardado desde el panel.
 * `proxy`: «http://usuario:clave@host:puerto» (o «host:puerto:usuario:clave», como lo
 * dan algunos paneles). Vacío o ausente = se conserva el que ya está guardado.
 */
export const proxySpotifySchema = z.object({
  proxy: z.string().trim().max(1500, 'La dirección del proxy es demasiado larga.').optional(),
  pais: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^([a-z]{2})?$/, 'El país son 2 letras, por ejemplo «in» o «ve».')
    .optional(),
});
export type ProxySpotifyEntrada = z.infer<typeof proxySpotifySchema>;

/**
 * Por dónde sale a internet el robot de Gestión automática (cada plataforma por su lado):
 * «proxy» el proxy guardado, «casa» el internet de tu PC por un túnel SSH abierto, y
 * «servidor» la IP del servidor, sin proxy.
 */
export const SALIDAS_ROBOT = ['proxy', 'casa', 'servidor'] as const;
export type SalidaRobot = (typeof SALIDAS_ROBOT)[number];
export const salidaRobotSchema = z.enum(SALIDAS_ROBOT);
export const configSalidaSchema = z.object({ salida: salidaRobotSchema });
export type ConfigSalidaEntrada = z.infer<typeof configSalidaSchema>;

/** Lo que el panel ve del proxy: nunca la clave. */
export interface ProxySpotifyPublico {
  /** «panel» si se guardó desde la web, «servidor» si viene del .env, o null si no hay. */
  origen: 'panel' | 'servidor' | null;
  pista: string | null;
  pais: string | null;
  actualizadoEn: string | null;
  /** Por dónde sale el robot de Spotify. */
  salida?: SalidaRobot;
  /** Comando para abrir en la PC el túnel a tu internet (null: falta prepararlo). */
  comandoTunel?: string | null;
}

/** Resultado de probar el proxy: la IP con la que sale el robot. */
export interface PruebaProxySpotify {
  ok: boolean;
  ip: string | null;
  pais: string | null;
  error: string | null;
}

/** Teclas especiales que se pueden mandar al captcha desde el panel. */
export const TECLAS_CAPTCHA_SPOTIFY = ['Enter', 'Backspace', 'Tab', 'Escape', 'Space'] as const;
export type TeclaCaptchaSpotify = (typeof TECLAS_CAPTCHA_SPOTIFY)[number];

/** Clic sobre la imagen del captcha, en píxeles de la página del robot. */
export const clicCaptchaSpotifySchema = z.object({
  x: z.number().int().min(0).max(4000),
  y: z.number().int().min(0).max(4000),
});

/** Texto o tecla para el captcha (lo que la persona escribiría en el teclado). */
export const teclasCaptchaSpotifySchema = z
  .object({
    texto: z.string().max(100).optional(),
    tecla: z.enum(TECLAS_CAPTCHA_SPOTIFY).optional(),
  })
  .refine((e) => !!e.texto || !!e.tecla, { message: 'Escribe algo o elige una tecla.' });

/** Rueda del mouse sobre el captcha (positivo baja). */
export const ruedaCaptchaSpotifySchema = z.object({
  dy: z.number().int().min(-2000).max(2000),
});

/** Lo que ve el robot mientras espera que alguien resuelva el captcha. */
export interface CaptchaSpotifyVista {
  /** data:image/jpeg;base64,… */
  imagen: string;
  ancho: number;
  alto: number;
  venceEn: string;
}

/** Lo que el robot puede hacer dentro de una cuenta Spotify principal. */
export const TIPOS_ACCION_SPOTIFY = ['cerrar_sesiones', 'quitar_apps', 'cambiar_clave'] as const;
export type TipoAccionSpotify = (typeof TIPOS_ACCION_SPOTIFY)[number];

/** Pide una acción del robot en una cuenta. La clave nueva solo para cambiar_clave. */
export const accionSpotifySchema = z
  .object({
    tipo: z.enum(TIPOS_ACCION_SPOTIFY),
    claveNueva: z
      .string()
      .min(10, 'Spotify pide al menos 10 caracteres.')
      .max(100)
      .regex(/^\S+$/, 'Sin espacios.')
      .optional(),
  })
  .refine((e) => e.tipo !== 'cambiar_clave' || !!e.claveNueva, {
    message: 'Escribe la contraseña nueva.',
    path: ['claveNueva'],
  });
export type AccionSpotifyEntrada = z.infer<typeof accionSpotifySchema>;
