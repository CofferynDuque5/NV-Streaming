/** Esquemas del editor visual: bloques, páginas, versiones y tema (fase 2). */
import { z } from 'zod';
import { IDS_PALETAS, IDS_TEMPORADAS } from '../sitio-paletas.js';
import { IDS_PLANTILLAS } from '../sitio-plantillas.js';
import { enlacesDelTexto, esEnlaceSeguro } from '../sitio-texto.js';
import { CATEGORIAS_SERVICIO } from '../categorias.js';
import { correoSchema, textoOpcional, uuidSchema } from './comunes.js';

export * from '../sitio-paletas.js';
export * from '../sitio-texto.js';

/** Máximo de bloques por página. */
export const MAX_BLOQUES = 40;
/** Tamaño máximo de una imagen del sitio. */
export const MEDIO_MAX_MB = 4;
/** ZIP con varias imágenes para la biblioteca del sitio: peso máximo y cuántas imágenes. */
export const MEDIOS_ZIP_MAX_MB = 30;
export const MEDIOS_ZIP_MAX_IMAGENES = 100;

/** Misma expresión que la restricción `paginas_ruta_valida` de la base de datos. */
export const RUTA_PAGINA_REGEX = /^\/([a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*)?$/;

/**
 * Primer segmento de las rutas que ya usa la aplicación (paneles, acceso,
 * páginas fijas, API y archivos de Next.js). Una página del editor no puede
 * empezar por ninguno.
 */
export const RUTAS_RESERVADAS = [
  'admin',
  'ajustes',
  'api',
  'apple-icon',
  'configurar-2fa',
  'carrito',
  'catalogo',
  'cuenta',
  'editor',
  'favicon',
  'icon',
  'ingresar',
  'invitacion',
  'manifest',
  'marca',
  'next',
  '_next',
  'opengraph-image',
  'pago-sandbox',
  'panel',
  'planes',
  'politicas',
  'privacidad',
  'recuperar',
  'registro',
  'reporte-errores',
  'restablecer',
  'revendedor',
  'revendedores',
  'robots',
  'servicios',
  'sitemap',
  'sitio',
  'terminos',
  'twitter-image',
  'verificacion-2fa',
  'verificar-correo',
] as const;

export function esRutaReservada(ruta: string): boolean {
  const primero = ruta.split('/')[1] ?? '';
  return (RUTAS_RESERVADAS as readonly string[]).includes(primero);
}

/** Normaliza lo que escribe la persona: minúsculas, con "/" inicial y sin "/" final. */
function normalizarRuta(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  let r = v.trim().toLowerCase();
  if (!r.startsWith('/')) r = `/${r}`;
  while (r.length > 1 && r.endsWith('/')) r = r.slice(0, -1);
  return r;
}

/** Ruta con el formato válido (sin comprobar si está reservada). */
export const formatoRutaSchema = z.preprocess(
  normalizarRuta,
  z
    .string({ error: 'Escribe la ruta.' })
    .max(80, 'La ruta no puede superar 80 caracteres.')
    .regex(
      RUTA_PAGINA_REGEX,
      'Usa minúsculas, números y guiones, separados por / (p. ej. /nosotros).',
    ),
);

export const rutaPaginaSchema = formatoRutaSchema.refine((r) => !esRutaReservada(r), {
  error: 'Esa ruta la usa la aplicación. Elige otra.',
});

// ---------------------------------------------------------------------------
// Piezas comunes de los bloques

const texto = (max: number, vacio = 'Este campo es obligatorio.') =>
  z.string({ error: vacio }).trim().min(1, vacio).max(max, `Máximo ${max} caracteres.`);

const MENSAJE_ENLACE =
  'Usa una ruta del sitio que empiece por / (p. ej. /catalogo) o una dirección https://.';

export const enlaceSchema = z
  .string({ error: 'Escribe el enlace.' })
  .trim()
  .min(1, 'Escribe el enlace.')
  .max(300, 'El enlace no puede superar 300 caracteres.')
  .refine(esEnlaceSeguro, { error: MENSAJE_ENLACE });

/** Texto con el marcado seguro del editor; sus enlaces deben ser seguros. */
const textoConMarcado = (max: number, vacio?: string) =>
  texto(max, vacio).superRefine((v, ctx) => {
    for (const url of enlacesDelTexto(v)) {
      if (!esEnlaceSeguro(url)) {
        ctx.addIssue({
          code: 'custom',
          message: `El enlace «${url.slice(0, 60)}» no está permitido. ${MENSAJE_ENLACE}`,
        });
      }
    }
  });

export const botonSitioSchema = z.object({
  texto: texto(40, 'Escribe el texto del botón.'),
  enlace: enlaceSchema,
});
export type BotonSitio = z.infer<typeof botonSitioSchema>;

export const imagenSitioSchema = z.object({
  medioId: uuidSchema,
  alt: texto(200, 'Describe la imagen para quien no puede verla.'),
});
export type ImagenSitio = z.infer<typeof imagenSitioSchema>;

const opcional = <S extends z.ZodType>(s: S) => s.nullable().optional();

export const ICONOS_SITIO = [
  'insignia',
  'tarjeta',
  'candado',
  'soporte',
  'billetera',
  'capas',
  'tienda',
  'escudo',
  'rayo',
  'reloj',
  'estrella',
  'corazon',
  'globo',
  'pantalla',
  'regalo',
  'personas',
  'mensaje',
  'check',
] as const;
export type IconoSitio = (typeof ICONOS_SITIO)[number];

export const FONDOS_BLOQUE = ['normal', 'suave', 'acento'] as const;
export type FondoBloque = (typeof FONDOS_BLOQUE)[number];

const base = {
  id: z
    .string({ error: 'Falta el identificador del bloque.' })
    .regex(/^[a-z0-9]{4,16}$/, 'Identificador de bloque no válido.'),
  /** Ancla para enlazar a la sección (p. ej. /#como-funciona). */
  ancla: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z][a-z0-9-]{0,39}$/, 'Usa minúsculas, números y guiones (p. ej. precios).')
      .nullable()
      .optional(),
  ),
  fondo: z.enum(FONDOS_BLOQUE).default('normal'),
};

const encabezado = {
  etiqueta: textoOpcional(60),
  titulo: texto(120, 'Escribe el título.'),
  subtitulo: textoOpcional(300),
};

// ---------------------------------------------------------------------------
// Bloques

/** Slug de un servicio del catálogo (vacío = ninguno). */
const slugOpcional = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Servicio no válido.')
    .max(80)
    .nullable()
    .optional(),
);

/**
 * Otra diapositiva del carrusel de la portada. Con un servicio, muestra su
 * precio «desde» y su tarjeta al frente; con un universo, las tarjetas de ese
 * universo.
 */
export const diapositivaPortadaSchema = z.object({
  etiqueta: textoOpcional(60),
  titulo: texto(120, 'Escribe el título.'),
  destacado: textoOpcional(60),
  subtitulo: textoOpcional(300),
  servicio: slugOpcional,
  categoria: z.preprocess(
    (v) => (v === '' ? null : v),
    z.enum(CATEGORIAS_SERVICIO).nullable().optional(),
  ),
  botonPrimario: opcional(botonSitioSchema),
  botonSecundario: opcional(botonSitioSchema),
});
export type DiapositivaPortada = z.infer<typeof diapositivaPortadaSchema>;
/** Diapositivas además de la principal. */
export const MAX_DIAPOSITIVAS_PORTADA = 5;

export const bloquePortadaSchema = z.object({
  ...base,
  tipo: z.literal('portada'),
  etiqueta: textoOpcional(60),
  titulo: texto(120, 'Escribe el título.'),
  /** Parte del título que se resalta con el color de la marca. */
  destacado: textoOpcional(60),
  subtitulo: textoOpcional(300),
  botonPrimario: opcional(botonSitioSchema),
  botonSecundario: opcional(botonSitioSchema),
  imagen: opcional(imagenSitioSchema),
  /** Sin imagen, muestra la ilustración del panel hecha con CSS. */
  ilustracion: z.boolean().default(true),
  /**
   * Carrusel: más diapositivas que rotan después de la principal. Sin el campo
   * (portadas guardadas antes del carrusel), la del inicio usa las de fábrica.
   */
  diapositivas: z.array(diapositivaPortadaSchema).max(MAX_DIAPOSITIVAS_PORTADA).optional(),
  /** Segundos que se muestra cada diapositiva. */
  segundos: z.number().int().min(3).max(20).default(7),
});

export const bloquePlanesSchema = z.object({
  ...base,
  tipo: z.literal('planes'),
  ...encabezado,
  /** Slug del servicio para mostrar solo sus planes; vacío = todo el catálogo. */
  servicio: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Servicio no válido.')
      .max(80)
      .nullable()
      .optional(),
  ),
});

export const bloqueBeneficiosSchema = z.object({
  ...base,
  tipo: z.literal('beneficios'),
  ...encabezado,
  /** tarjetas: rejilla; lista: texto y lista; compacta: franja de confianza bajo la portada. */
  variante: z.enum(['tarjetas', 'lista', 'compacta']).default('tarjetas'),
  boton: opcional(botonSitioSchema),
  elementos: z
    .array(
      z.object({
        icono: z.enum(ICONOS_SITIO, { error: 'Elige un icono.' }),
        titulo: texto(80, 'Escribe el título.'),
        texto: texto(300, 'Escribe el texto.'),
      }),
    )
    .min(1, 'Añade al menos un beneficio.')
    .max(12, 'Máximo 12 beneficios.'),
});

export const bloquePasosSchema = z.object({
  ...base,
  tipo: z.literal('pasos'),
  ...encabezado,
  elementos: z
    .array(
      z.object({ titulo: texto(80, 'Escribe el título.'), texto: texto(300, 'Escribe el texto.') }),
    )
    .min(1, 'Añade al menos un paso.')
    .max(8, 'Máximo 8 pasos.'),
});

export const bloqueTestimoniosSchema = z.object({
  ...base,
  tipo: z.literal('testimonios'),
  ...encabezado,
  elementos: z
    .array(
      z.object({
        cita: texto(500, 'Escribe el testimonio.'),
        autor: texto(80, 'Escribe quién lo dijo.'),
        detalle: textoOpcional(80),
      }),
    )
    .min(1, 'Añade al menos un testimonio.')
    .max(12, 'Máximo 12 testimonios.'),
});

export const bloquePreguntasSchema = z.object({
  ...base,
  tipo: z.literal('preguntas'),
  ...encabezado,
  elementos: z
    .array(
      z.object({
        pregunta: texto(200, 'Escribe la pregunta.'),
        respuesta: textoConMarcado(2000, 'Escribe la respuesta.'),
      }),
    )
    .min(1, 'Añade al menos una pregunta.')
    .max(30, 'Máximo 30 preguntas.'),
});

export const bloqueLlamadaSchema = z.object({
  ...base,
  tipo: z.literal('llamada'),
  titulo: texto(120, 'Escribe el título.'),
  texto: textoOpcional(300),
  boton: botonSitioSchema,
  botonSecundario: opcional(botonSitioSchema),
});

export const bloqueTextoSchema = z.object({
  ...base,
  tipo: z.literal('texto'),
  titulo: textoOpcional(120),
  contenido: textoConMarcado(5000, 'Escribe el texto.'),
});

export const PROPORCIONES_IMAGEN = ['16:9', '4:3', '1:1', '21:9'] as const;

export const bloqueImagenSchema = z.object({
  ...base,
  tipo: z.literal('imagen'),
  medioId: uuidSchema,
  alt: texto(200, 'Describe la imagen para quien no puede verla.'),
  leyenda: textoOpcional(200),
  proporcion: z.enum(PROPORCIONES_IMAGEN).default('16:9'),
});

export const bloqueBannerSchema = z.object({
  ...base,
  tipo: z.literal('banner'),
  texto: texto(200, 'Escribe el aviso.'),
  tono: z.enum(['info', 'exito', 'aviso']).default('info'),
  enlace: opcional(botonSitioSchema),
});

// ---------------------------------------------------------------------------
// Bloques de la tienda: se llenan solos con datos reales (catálogo, pedidos del
// mes, métodos de cobro y contacto). Sin datos, no se muestran.

const categoriaOpcional = z.preprocess(
  (v) => (v === '' ? null : v),
  z.enum(CATEGORIAS_SERVICIO, { error: 'Elige un universo de la lista.' }).nullable().optional(),
);

/** Universos (categorías) con cuántos servicios tiene cada uno. */
export const bloqueUniversosSchema = z.object({
  ...base,
  tipo: z.literal('universos'),
  ...encabezado,
});

export const VARIANTES_SERVICIOS = ['rejilla', 'carril', 'tira'] as const;
export const ORDENES_SERVICIOS = ['recomendados', 'menor', 'az'] as const;

/** Tarjetas de servicio del catálogo con su precio desde y el botón del carrito. */
export const bloqueServiciosSchema = z.object({
  ...base,
  tipo: z.literal('servicios'),
  ...encabezado,
  /** rejilla: cuadrícula; carril: fila que se desliza; tira: franja de tarjetas sin precios. */
  variante: z.enum(VARIANTES_SERVICIOS).default('rejilla'),
  /** Solo los servicios de un universo; vacío = todos. */
  categoria: categoriaOpcional,
  orden: z.enum(ORDENES_SERVICIOS).default('recomendados'),
  limite: z.coerce
    .number({ error: 'Escribe un número.' })
    .int('Escribe un número entero.')
    .min(1, 'Muestra al menos 1 servicio.')
    .max(24, 'Máximo 24 servicios.')
    .default(8),
  /** Chips para filtrar por universo sin salir de la página. */
  filtros: z.boolean().default(false),
});

/** «Lo más pedido»: los servicios con más activaciones y renovaciones en 30 días. */
export const bloqueRankingSchema = z.object({
  ...base,
  tipo: z.literal('ranking'),
  ...encabezado,
  limite: z.coerce.number().int().min(3, 'Muestra al menos 3.').max(10, 'Máximo 10.').default(5),
});

export const CATEGORIAS_CARTELERA = ['serie', 'pelicula', 'deporte', 'anime', 'novela'] as const;
export type CategoriaCartelera = (typeof CATEGORIAS_CARTELERA)[number];
export const TONOS_CARTELERA = [
  'rojo',
  'vino',
  'naranja',
  'azul',
  'celeste',
  'morado',
  'verde',
  'gris',
] as const;
export type TonoCartelera = (typeof TONOS_CARTELERA)[number];

/**
 * «Cartelera de la semana»: lo más visto y los estrenos, escritos a mano en el
 * editor. Cada título lleva su plataforma, una insignia («TOP 1», «ESTRENO»,
 * «29 SEPT») y, si se quiere, un póster de la biblioteca.
 */
export const bloqueCarteleraSchema = z.object({
  ...base,
  tipo: z.literal('cartelera'),
  ...encabezado,
  /** Chips Todo / Series / Películas / Deportes / Anime / Novelas. */
  filtros: z.boolean().default(true),
  boton: opcional(botonSitioSchema),
  elementos: z
    .array(
      z.object({
        titulo: texto(80, 'Escribe el título.'),
        categoria: z.enum(CATEGORIAS_CARTELERA, { error: 'Elige el tipo.' }),
        plataforma: textoOpcional(30),
        /** «TOP 1» pinta el número grande; «ESTRENO» o una fecha, solo la insignia. */
        insignia: textoOpcional(20),
        detalle: textoOpcional(80),
        tono: z.enum(TONOS_CARTELERA, { error: 'Elige un color.' }).default('azul'),
        imagen: opcional(imagenSitioSchema),
      }),
    )
    .min(1, 'Añade al menos un título.')
    .max(24, 'Máximo 24 títulos.'),
});

/** Combos del catálogo (dos o más servicios con precio especial). */
export const bloqueCombosSchema = z.object({
  ...base,
  tipo: z.literal('combos'),
  ...encabezado,
});

/** Métodos de pago activos en el panel de cobros (más el saldo de la billetera). */
export const bloqueMetodosPagoSchema = z.object({
  ...base,
  tipo: z.literal('metodos-pago'),
  ...encabezado,
});

/** Invitación al canal de WhatsApp. Solo se ve si el canal está configurado. */
export const bloqueCanalSchema = z.object({
  ...base,
  tipo: z.literal('canal'),
  etiqueta: textoOpcional(60),
  titulo: texto(120, 'Escribe el título.'),
  texto: textoOpcional(300),
  boton: texto(40, 'Escribe el texto del botón.'),
});

export const VISUALES_PANEL = ['ninguno', 'billetera', 'universo'] as const;

/** Panel destacado con texto, lista de puntos, botones y un visual opcional. */
export const bloquePanelSchema = z.object({
  ...base,
  tipo: z.literal('panel'),
  etiqueta: textoOpcional(60),
  titulo: texto(120, 'Escribe el título.'),
  /** Parte del título que se pinta con el degradado de la marca. */
  resaltado: textoOpcional(60),
  texto: textoOpcional(400),
  puntos: z.array(texto(120, 'Escribe el punto.')).max(6, 'Máximo 6 puntos.').default([]),
  boton: opcional(botonSitioSchema),
  botonSecundario: opcional(botonSitioSchema),
  /** billetera: tarjeta NV (sin saldo); universo: tarjetas de los servicios de `categoria`. */
  visual: z.enum(VISUALES_PANEL).default('ninguno'),
  categoria: categoriaOpcional,
});

export const bloqueSitioSchema = z.discriminatedUnion(
  'tipo',
  [
    bloquePortadaSchema,
    bloquePlanesSchema,
    bloqueBeneficiosSchema,
    bloquePasosSchema,
    bloqueTestimoniosSchema,
    bloquePreguntasSchema,
    bloqueLlamadaSchema,
    bloqueTextoSchema,
    bloqueImagenSchema,
    bloqueBannerSchema,
    bloqueUniversosSchema,
    bloqueServiciosSchema,
    bloqueRankingSchema,
    bloqueCarteleraSchema,
    bloqueCombosSchema,
    bloqueMetodosPagoSchema,
    bloqueCanalSchema,
    bloquePanelSchema,
  ],
  { error: 'Tipo de bloque desconocido.' },
);
export type BloqueSitio = z.output<typeof bloqueSitioSchema>;
export type TipoBloque = BloqueSitio['tipo'];
export type BloqueDe<T extends TipoBloque> = Extract<BloqueSitio, { tipo: T }>;

export const TIPOS_BLOQUE = [
  'portada',
  'planes',
  'beneficios',
  'pasos',
  'testimonios',
  'preguntas',
  'llamada',
  'texto',
  'imagen',
  'banner',
  'universos',
  'servicios',
  'ranking',
  'cartelera',
  'combos',
  'metodos-pago',
  'canal',
  'panel',
] as const satisfies readonly TipoBloque[];

/** Lista de bloques de una página: como mucho 40, con ids y anclas sin repetir. */
export const contenidoPaginaSchema = z
  .array(bloqueSitioSchema)
  .max(MAX_BLOQUES, `Una página admite como máximo ${MAX_BLOQUES} bloques.`)
  .superRefine((bloques, ctx) => {
    const ids = new Set<string>();
    const anclas = new Set<string>();
    bloques.forEach((b, i) => {
      if (ids.has(b.id)) {
        ctx.addIssue({ code: 'custom', path: [i, 'id'], message: 'Bloque repetido.' });
      }
      ids.add(b.id);
      if (b.ancla) {
        if (anclas.has(b.ancla)) {
          ctx.addIssue({
            code: 'custom',
            path: [i, 'ancla'],
            message: 'Otra sección ya usa esa ancla.',
          });
        }
        anclas.add(b.ancla);
      }
    });
  });

/** Ids de las imágenes que usa una lista de bloques. */
export function mediosDeBloques(bloques: readonly BloqueSitio[]): string[] {
  const ids = new Set<string>();
  for (const b of bloques) {
    if (b.tipo === 'imagen') ids.add(b.medioId);
    if (b.tipo === 'portada' && b.imagen) ids.add(b.imagen.medioId);
    if (b.tipo === 'cartelera') {
      for (const e of b.elementos) if (e.imagen) ids.add(e.imagen.medioId);
    }
  }
  return [...ids];
}

// ---------------------------------------------------------------------------
// Páginas, versiones, imágenes y tema

const tituloPagina = texto(120, 'Escribe el título de la página.');

export const crearPaginaSchema = z.object({
  ruta: rutaPaginaSchema,
  titulo: tituloPagina,
  descripcion: textoOpcional(300),
  /** Plantilla con la que empieza el borrador (sus bloques); sin ella, la página empieza vacía. */
  plantilla: z.enum(IDS_PLANTILLAS, { error: 'Elige una plantilla de la lista.' }).optional(),
});
export type CrearPaginaEntrada = z.infer<typeof crearPaginaSchema>;

export const guardarBorradorSchema = z.object({
  titulo: tituloPagina,
  descripcion: textoOpcional(300),
  bloques: contenidoPaginaSchema,
  /** Fecha del borrador sobre el que se editó (control de concurrencia). */
  borradorActualizadoEn: z.iso.datetime({ error: 'Fecha no válida.' }).nullable(),
});
export type GuardarBorradorEntrada = z.infer<typeof guardarBorradorSchema>;

export const publicarPaginaSchema = z.object({
  nota: textoOpcional(200),
  borradorActualizadoEn: z.iso.datetime({ error: 'Fecha no válida.' }).nullable().optional(),
});
export type PublicarPaginaEntrada = z.infer<typeof publicarPaginaSchema>;

export const restaurarVersionSchema = z.object({
  numero: z.coerce.number({ error: 'Elige una versión.' }).int().min(1, 'Elige una versión.'),
});

export const consultaPaginaPublicaSchema = z.object({ ruta: formatoRutaSchema });

export const subirMedioSchema = z.object({
  textoAlternativo: texto(200, 'Describe la imagen para quien no puede verla.'),
});

export const temaSitioSchema = z.object({
  paleta: z.enum(IDS_PALETAS, { error: 'Elige una paleta.' }),
});
export type TemaSitioEntrada = z.infer<typeof temaSitioSchema>;

/** Días máximos que puede durar una temporada, para que nunca quede puesta por olvido. */
export const MAX_DIAS_TEMPORADA = 60;

/**
 * Activa una temporada hasta una fecha (luego el sitio vuelve solo al diseño
 * original) o la quita ya con `temporada: null`.
 */
export const temporadaSitioSchema = z
  .object({
    temporada: z.enum(IDS_TEMPORADAS, { error: 'Elige una temporada.' }).nullable(),
    hasta: z.iso
      .datetime({ offset: true, error: 'Indica hasta cuándo dura la temporada.' })
      .nullish(),
  })
  .superRefine((v, ctx) => {
    if (v.temporada === null) return;
    const fin = v.hasta ? Date.parse(v.hasta) : Number.NaN;
    const ahora = Date.now();
    if (!(fin > ahora)) {
      ctx.addIssue({
        code: 'custom',
        path: ['hasta'],
        message: 'La fecha de fin debe ser futura.',
      });
    } else if (fin - ahora > MAX_DIAS_TEMPORADA * 86_400_000) {
      ctx.addIssue({
        code: 'custom',
        path: ['hasta'],
        message: `La temporada puede durar hasta ${MAX_DIAS_TEMPORADA} días.`,
      });
    }
  })
  .transform((v) => ({
    temporada: v.temporada,
    hasta: v.temporada === null ? null : (v.hasta ?? null),
  }));
export type TemporadaSitioEntrada = z.output<typeof temporadaSitioSchema>;

// ---------------------------------------------------------------------------
// Contacto del sitio: WhatsApp, canal y redes (pie de página y botón de soporte)

const vacioANulo = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

/** Enlace https:// de uno de los dominios indicados (o sus subdominios), sin espacios. */
const enlaceDe = (dominios: readonly string[], mensaje: string) => {
  const hosts = dominios.map((d) => d.replace(/\./g, '\\.')).join('|');
  const forma = new RegExp(`^https://([a-z0-9-]+\\.)*(${hosts})(:443)?(/[^\\s"'<>]*)?$`, 'i');
  return z.preprocess(
    vacioANulo,
    z
      .string()
      .trim()
      .max(300, 'El enlace no puede superar 300 caracteres.')
      .regex(forma, mensaje)
      .nullable(),
  );
};

export const contactoSitioSchema = z.object({
  /** Número de WhatsApp de soporte con el código de país, solo dígitos (p. ej. 584141234567). */
  whatsapp: z.preprocess(
    (v) => (typeof v === 'string' ? v.replace(/[\s().+-]/g, '') || null : v),
    z
      .string()
      .regex(
        /^[1-9]\d{7,14}$/,
        'Escribe el número con el código de país, solo números (p. ej. 584141234567).',
      )
      .nullable(),
  ),
  canalWhatsapp: enlaceDe(
    ['whatsapp.com'],
    'Pega el enlace del canal o grupo (https://whatsapp.com/channel/…).',
  ),
  instagram: enlaceDe(['instagram.com'], 'Pega el enlace del perfil (https://instagram.com/…).'),
  tiktok: enlaceDe(['tiktok.com'], 'Pega el enlace del perfil (https://tiktok.com/@…).'),
  correo: z.preprocess(vacioANulo, correoSchema.nullable()),
});
export type ContactoSitio = z.output<typeof contactoSitioSchema>;

export const CONTACTO_VACIO: ContactoSitio = {
  whatsapp: null,
  canalWhatsapp: null,
  instagram: null,
  tiktok: null,
  correo: null,
};

export * from '../sitio-inicio.js';
export * from '../sitio-plantillas.js';
