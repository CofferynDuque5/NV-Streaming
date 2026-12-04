import { z } from 'zod';
import { SALIDAS_ROBOT } from './esquemas/codigos.js';
import { uuidSchema } from './esquemas/comunes.js';

/**
 * Robot que entra a las cuentas de Disney+ y Prime Video: revisa el vencimiento,
 * el estado y los perfiles, y hace los cambios que pide el equipo (contraseña,
 * dispositivos, perfiles y PIN). Si la plataforma pide un captcha o algo que el
 * robot no sabe resolver, se detiene y muestra la pantalla en el panel para que
 * una persona lo resuelva («ayuda en vivo»).
 */

export const PLATAFORMAS_ROBOT = ['disney', 'prime'] as const;
export type PlataformaRobot = (typeof PLATAFORMAS_ROBOT)[number];
export const plataformaRobotSchema = z.enum(PLATAFORMAS_ROBOT);

export const NOMBRE_PLATAFORMA_ROBOT: Record<PlataformaRobot, string> = {
  disney: 'Disney+',
  prime: 'Prime Video',
};

export const TIPOS_TAREA_ROBOT = [
  'revisar',
  'cambiar_clave',
  'cerrar_sesiones',
  'crear_perfil',
  'editar_perfil',
  'borrar_perfil',
  'poner_pin',
  'quitar_pin',
] as const;
export type TipoTareaRobot = (typeof TIPOS_TAREA_ROBOT)[number];

export const NOMBRE_TAREA_ROBOT: Record<TipoTareaRobot, string> = {
  revisar: 'Revisar',
  cambiar_clave: 'Cambiar contraseña',
  cerrar_sesiones: 'Sacar todos los dispositivos',
  crear_perfil: 'Crear perfil',
  editar_perfil: 'Cambiar nombre de perfil',
  borrar_perfil: 'Borrar perfil',
  poner_pin: 'Poner o cambiar PIN',
  quitar_pin: 'Quitar PIN',
};

export type EstadoTareaRobot =
  'en_cola' | 'trabajando' | 'esperando_ayuda' | 'lista' | 'error' | 'cancelada';

/** Lo que mostró la plataforma: al día, pago fallido, en pausa, caída/cancelada o no se pudo saber. */
export type SituacionPlataforma = 'al_dia' | 'pago_fallido' | 'pausa' | 'caida' | 'desconocida';

const nombrePerfil = z
  .string()
  .trim()
  .min(1, 'Escribe el nombre del perfil.')
  .max(30, 'El nombre del perfil es de máximo 30 letras.');
const pin = z
  .string()
  .trim()
  .regex(/^\d{4}$/, 'El PIN son 4 números.');

/**
 * Lo que se le pide al robot. `perfilId` une el perfil de la web de la plataforma
 * con el del panel: si el cambio sale bien, también se actualiza en el panel
 * (nombre o PIN) y se avisa al cliente que usa ese perfil.
 */
export const pedirTareaRobotSchema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('revisar') }),
  z.object({
    tipo: z.literal('cambiar_clave'),
    /** Vacío: el robot inventa una clave segura. */
    clave: z
      .string()
      .min(8, 'La contraseña nueva es de al menos 8 letras.')
      .max(64, 'La contraseña nueva es de máximo 64 letras.')
      .optional(),
  }),
  z.object({ tipo: z.literal('cerrar_sesiones') }),
  z.object({
    tipo: z.literal('crear_perfil'),
    nombre: nombrePerfil,
    perfilId: uuidSchema.optional(),
  }),
  z.object({
    tipo: z.literal('editar_perfil'),
    /** Nombre como está hoy en la plataforma. */
    nombreWeb: nombrePerfil,
    nombre: nombrePerfil,
    perfilId: uuidSchema.optional(),
  }),
  z.object({ tipo: z.literal('borrar_perfil'), nombreWeb: nombrePerfil }),
  z.object({
    tipo: z.literal('poner_pin'),
    nombreWeb: nombrePerfil,
    pin,
    perfilId: uuidSchema.optional(),
  }),
  z.object({
    tipo: z.literal('quitar_pin'),
    nombreWeb: nombrePerfil,
    perfilId: uuidSchema.optional(),
  }),
]);
export type PedirTareaRobotEntrada = z.infer<typeof pedirTareaRobotSchema>;

/** Varias cuentas a revisar de una vez (vacío: todas las de la plataforma). */
export const revisarPlataformaSchema = z.object({
  cuentaIds: z.array(uuidSchema).max(500).optional(),
});
export type RevisarPlataformaEntrada = z.infer<typeof revisarPlataformaSchema>;

/** País de las IP del proxy para esta plataforma (el proxy es el mismo del robot de Spotify). */
export const configRobotSchema = z.object({
  pais: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^([a-z]{2})?$/, 'El país son 2 letras, por ejemplo «us» o «co».'),
});
export type ConfigRobotEntrada = z.infer<typeof configRobotSchema>;

// ── Ayuda en vivo ─────────────────────────────────────────────────────────────

/** Clic, texto o tecla que la persona manda a la pantalla del robot. */
export const gestoAyudaSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal('clic'),
    /** Posición en la imagen, de 0 a 1 (así no importa el tamaño en que se ve). */
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
  }),
  z.object({ tipo: z.literal('texto'), texto: z.string().min(1).max(200) }),
  z.object({
    tipo: z.literal('tecla'),
    tecla: z.enum(['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown']),
  }),
  z.object({ tipo: z.literal('rueda'), dy: z.number().int().min(-2000).max(2000) }),
  /** La persona terminó: el robot sigue. */
  z.object({ tipo: z.literal('listo') }),
  /** La persona no quiere seguir: la tarea se cancela. */
  z.object({ tipo: z.literal('cancelar') }),
  /**
   * Mientras se mira en vivo: el robot se detiene en su siguiente paso y le da el control
   * a la persona (como cuando pide ayuda). Lo que ella pulse lo aprende para la próxima.
   */
  z.object({ tipo: z.literal('tomar') }),
]);
export type GestoAyuda = z.infer<typeof gestoAyudaSchema>;

export interface PantallaAyuda {
  /** data:image/jpeg;base64,… */
  imagen: string;
  ancho: number;
  alto: number;
  /** Qué tiene que hacer la persona («Resuelve el captcha», «Escribe el código…»). */
  mensaje: string;
  /** Hasta cuándo espera el robot antes de rendirse (null: está trabajando solo). */
  venceEn: string | null;
  /**
   * true: el robot espera a la persona (se puede hacer clic y escribir). false: se está
   * mirando en vivo lo que hace el robot; para intervenir se pide «Tomar el control».
   */
  esperando: boolean;
  /** Se pidió tomar el control y el robot se detendrá en su siguiente paso. */
  controlPedido?: boolean;
  /** Con qué IP sale el robot («IP 1.2.3.4 (CO) del proxy»), si se sabe. */
  salida?: string;
}

/** Lo que el robot aprendió de una persona: qué pulsó cuando no encontraba un paso. */
export interface AprendizajeRobotPublico {
  id: string;
  /** El paso que buscaba («Cuenta», «Cambiar contraseña»…). */
  paso: string;
  /** Lo que pulsó la persona (texto del botón o enlace). */
  texto: string;
  veces: number;
  actualizadoEn: string;
}

// ── Lo que ve el panel ────────────────────────────────────────────────────────

export interface PerfilWeb {
  nombre: string;
  /** null si no se pudo saber. */
  conPin: boolean | null;
}

/** Cómo quedó un perfil del panel frente a la web de la plataforma. */
export interface ComparacionPerfil {
  posicion: number;
  /** Perfil del panel en esa posición (por número), o null si sobra en la web. */
  panel: { perfilId: string; numero: number; nombre: string; conPin: boolean } | null;
  /** Perfil de la web en esa posición, o null si falta en la web. */
  web: PerfilWeb | null;
  /** igual | otro_nombre | falta_en_web | sobra_en_web | pin_distinto */
  resultado: 'igual' | 'otro_nombre' | 'falta_en_web' | 'sobra_en_web' | 'pin_distinto';
}

export interface DiagnosticoRobot {
  paso: string;
  url: string;
  textos: string[];
  en: string;
}

export interface LecturaPlataforma {
  situacion: SituacionPlataforma;
  plan: string | null;
  /** AAAA-MM-DD, o null si no se encontró. */
  vencimiento: string | null;
  perfiles: PerfilWeb[] | null;
  dispositivos: number | null;
}

export interface TareaRobotPublica {
  id: string;
  tipo: TipoTareaRobot;
  estado: EstadoTareaRobot;
  /** Resumen sin claves ni PIN: «Ana → Ana TV», «PIN de Ana». */
  detalle: string | null;
  mensaje: string | null;
  lectura: LecturaPlataforma | null;
  /** Si al revisar se actualizó la fecha de vencimiento de la cuenta en la web. */
  fechaAplicada: boolean;
  fechaAnterior: string | null;
  diagnostico: DiagnosticoRobot | null;
  creadaEn: string;
  terminadaEn: string | null;
  /** Nombre de la PC que la tomó (null: la hace el servidor o aún no la toma nadie). */
  enPc?: string | null;
}

export interface CuentaRobotPublica {
  cuentaId: string;
  pista: string;
  servicio: string;
  estadoCuenta: string;
  facturaEn: string | null;
  conSesion: boolean;
  perfilesPanel: {
    perfilId: string;
    numero: number;
    nombre: string;
    conPin: boolean;
    estado: string;
  }[];
  /** Última revisión que salió bien. */
  ultimaRevision: TareaRobotPublica | null;
  comparacion: ComparacionPerfil[] | null;
  /** Últimas tareas (la más nueva primero). */
  tareas: TareaRobotPublica[];
}

export interface ListaRobotPublica {
  plataforma: PlataformaRobot;
  pais: string | null;
  /** El proxy (el mismo del robot de Spotify) está configurado. */
  conProxy: boolean;
  /** Por dónde sale el robot en esta plataforma («pc»: lo hace el robot en tu PC). */
  salida: SalidaPlataforma;
  /** PCs vinculadas para hacer las tareas («Robot en tu PC»). */
  pcs: RobotPcPublico[];
  /** Comando para abrir en la PC el túnel a tu internet (null: falta prepararlo). */
  comandoTunel: string | null;
  corriendo: boolean;
  cuentas: CuentaRobotPublica[];
  /** Lo que el robot aprendió de las personas en esta plataforma. */
  aprendizajes: AprendizajeRobotPublico[];
}

// ── Robot en tu PC ──────────────────────────────────────────────────────────

/**
 * Por dónde trabaja el robot en Disney+ y Prime Video: las salidas del servidor
 * (proxy, tu internet o el servidor) o «pc»: el programa NV Robot en tu PC toma las
 * tareas y las hace en tu propio Chrome, con tu internet.
 */
export const SALIDAS_PLATAFORMA = [...SALIDAS_ROBOT, 'pc'] as const;
export type SalidaPlataforma = (typeof SALIDAS_PLATAFORMA)[number];
export const configSalidaPlataformaSchema = z.object({ salida: z.enum(SALIDAS_PLATAFORMA) });

/** Una PC vinculada. Nunca sale su llave. */
export interface RobotPcPublico {
  id: string;
  nombre: string;
  creadaEn: string;
  /** Última vez que preguntó por tareas (null: nunca). */
  ultimaVezEn: string | null;
  /** Preguntó por tareas hace menos de 2 minutos (el programa está abierto). */
  conectada: boolean;
}

export const vincularPcSchema = z.object({
  nombre: z
    .string()
    .trim()
    .min(1, 'Ponle un nombre a la PC.')
    .max(60, 'El nombre es de máximo 60 letras.'),
});
export type VincularPcEntrada = z.infer<typeof vincularPcSchema>;

/** La llave de la PC: se muestra una sola vez, al vincularla. */
export interface PcVinculada {
  id: string;
  nombre: string;
  llave: string;
}

/** Trabajo que recibe la PC (con la clave: solo viaja a una PC vinculada, por HTTPS). */
export interface TareaPc {
  id: string;
  plataforma: PlataformaRobot;
  tipo: TipoTareaRobot;
  correo: string;
  clave: string;
  /** Cookies guardadas (JSON de Playwright), o null para entrar de cero. */
  sesion: string | null;
  /** Clave nueva, PIN o nombres de perfil, según la tarea. */
  datos: { clave?: string; pin?: string; nombre?: string; nombreWeb?: string };
  /** PIN guardados en el panel por nombre de perfil (para entrar a un perfil con PIN). */
  pines: { nombre: string; pin: string }[];
  /** Lo que pulsaron personas otras veces, por paso. */
  aprendido: Record<string, string[]>;
}

const perfilWebSchema = z.object({
  nombre: z.string().max(60),
  conPin: z.boolean().nullable(),
});
const diagnosticoSchema = z.object({
  paso: z.string().max(80),
  url: z.string().max(300),
  textos: z.array(z.string().max(300)).max(80),
  en: z.string().max(40),
});
const lecturaSchema = z.object({
  situacion: z.enum(['al_dia', 'pago_fallido', 'pausa', 'caida', 'desconocida']),
  plan: z.string().max(120).nullable(),
  vencimiento: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  perfiles: z.array(perfilWebSchema).max(20).nullable(),
  dispositivos: z.number().int().min(0).max(1000).nullable(),
});

/** Lo que la PC avisa al terminar: el resultado y la sesión, o el error. */
export const finTareaPcSchema = z.union([
  z.object({
    resultado: z.object({
      lectura: lecturaSchema.optional(),
      perfiles: z.array(perfilWebSchema).max(20).optional(),
      mensaje: z.string().max(300).nullable(),
      diagnostico: diagnosticoSchema.nullable().optional(),
      claveNueva: z.string().min(8).max(64).optional(),
      nombrePanel: z.string().max(40).optional(),
      pin: z
        .string()
        .regex(/^\d{4}$/)
        .nullable()
        .optional(),
    }),
    /** Cookies de la sesión (JSON de Playwright). */
    sesion: z.string().max(900_000),
  }),
  z.object({
    error: z.object({
      motivo: z.string().max(30),
      mensaje: z.string().max(300),
      diagnostico: diagnosticoSchema.nullable().optional(),
    }),
  }),
]);
export type FinTareaPc = z.infer<typeof finTareaPcSchema>;

export const ayudaPcSchema = z.object({ mensaje: z.string().min(1).max(300) });
export const codigoPcSchema = z.object({ desde: z.string().datetime() });
export const aprenderPcSchema = z.object({
  paso: z.string().min(1).max(80),
  texto: z.string().min(1).max(80),
});
