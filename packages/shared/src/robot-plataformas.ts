import { z } from 'zod';
import { uuidSchema } from './esquemas/comunes.js';

/**
 * Gestión automática: el equipo pide tareas (revisar, contraseña, dispositivos,
 * perfiles y PIN) y las hace un programa en una PC vinculada («Robot en tu PC»):
 * NV ACCESS o NV Robot. El servidor no entra a las plataformas: solo guarda las
 * tareas y se las da a la PC. Si sale un captcha, se resuelve en esa PC.
 */

export const PLATAFORMAS_ROBOT = [
  'disney',
  'prime',
  'netflix',
  'max',
  'paramount',
  'crunchyroll',
  'vix',
  'youtube',
  'apple',
  'spotify',
  'chatgpt',
] as const;
export type PlataformaRobot = (typeof PLATAFORMAS_ROBOT)[number];
export const plataformaRobotSchema = z.enum(PLATAFORMAS_ROBOT);
export const esPlataformaRobot = (v: string): v is PlataformaRobot =>
  (PLATAFORMAS_ROBOT as readonly string[]).includes(v);

/** Las que sabe hacer el programa NV Robot (el primero); NV ACCESS las hace todas. */
export const PLATAFORMAS_NV_ROBOT = ['disney', 'prime'] as const;

/**
 * «Cambiar contraseña» con el enlace de restablecer (solo NV ACCESS): enciende la NVPN en el
 * país de la cuenta (`TareaPc.pais`), pide el enlace en la web de la plataforma, lo pide al
 * panel con POST tareas/:id/enlace y crea ahí la clave de `datos.clave`.
 */
export const CLAVE_POR_ENLACE = ['netflix'] as const;

/**
 * País de una cuenta por su correo: las cuentas privadas llevan el país al final, antes de la
 * arroba, como «.xx». Se lee después del último «+» si lo hay («ana+juan.perez2.co@outlook.com»
 * → «CO»), y si no, del propio usuario («lucas_cella.br@xuxaro.com» → «BR»). null si no termina
 * en «.xx». Ojo: un correo normal cuyo usuario acabe en dos letras tras un punto («jo.de@gmail.com»
 * → «DE») también se lee como país; todas las cuentas del panel llevan el país así a propósito.
 */
export function paisDeCorreo(correo: string | null | undefined): string | null {
  const local = (correo ?? '').trim().toLowerCase().split('@')[0] ?? '';
  const etiqueta = local.includes('+') ? local.slice(local.lastIndexOf('+') + 1) : local;
  const m = /\.([a-z]{2})$/.exec(etiqueta);
  return m ? m[1]!.toUpperCase() : null;
}

/** Cómo va el último «Cambiar contraseña» que pidió un cliente o revendedor (sin la clave). */
export interface EstadoCambioClave {
  /** null: nunca se pidió. */
  estado: EstadoTareaRobot | null;
  mensaje: string | null;
  creadaEn: string | null;
  terminadaEn: string | null;
}
/** «Ya la cambié yo»: marca a mano el cambio de contraseña ya hecho. Si se escribe la clave
 * que quedó, el panel la guarda; si se deja vacía, se conserva la que ya tiene el panel. */
export const marcarClaveCambiadaSchema = z.object({
  clave: z.string().min(8).max(64).optional(),
});
export type MarcarClaveCambiada = z.infer<typeof marcarClaveCambiadaSchema>;

export type PlataformaNvRobot = (typeof PLATAFORMAS_NV_ROBOT)[number];

export const NOMBRE_PLATAFORMA_ROBOT: Record<PlataformaRobot, string> = {
  disney: 'Disney+',
  prime: 'Prime Video',
  netflix: 'Netflix',
  max: 'HBO Max',
  paramount: 'Paramount+',
  crunchyroll: 'Crunchyroll',
  vix: 'ViX',
  youtube: 'YouTube Premium',
  apple: 'Apple TV+',
  spotify: 'Spotify',
  chatgpt: 'ChatGPT',
};

/** Programa que corre en la PC vinculada. */
export const PROGRAMAS_PC = ['nv_access', 'nv_robot'] as const;
export type ProgramaPc = (typeof PROGRAMAS_PC)[number];
export const NOMBRE_PROGRAMA_PC: Record<ProgramaPc, string> = {
  nv_access: 'NV ACCESS',
  nv_robot: 'NV Robot',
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
  'recuperar_clave',
  'enviar_codigo',
  'cortar_cliente',
  'cerrar_dispositivos',
  'activar_tv',
  'unir_plan',
  'flujo',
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
  recuperar_clave: 'Recuperar contraseña',
  enviar_codigo: 'Enviar código de inicio',
  cortar_cliente: 'Cortar cliente',
  cerrar_dispositivos: 'Cerrar dispositivos',
  activar_tv: 'Código QR (TV)',
  unir_plan: 'Unir al plan',
  flujo: 'Flujo grabado',
};

/** Tareas que sabe hacer NV Robot (el programa viejo); NV ACCESS las hace todas. */
export const TIPOS_NV_ROBOT: readonly TipoTareaRobot[] = [
  'revisar',
  'cambiar_clave',
  'cerrar_sesiones',
  'crear_perfil',
  'editar_perfil',
  'borrar_perfil',
  'poner_pin',
  'quitar_pin',
];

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
  .regex(/^\d{4,5}$/, 'El PIN son 4 números (5 en Prime Video).');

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
    /** Opcional: el perfil nace con ese PIN (lo pone NV ACCESS). */
    pin: pin.optional(),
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
  /** La plataforma manda al correo de la cuenta el enlace para crear otra contraseña. */
  z.object({ tipo: z.literal('recuperar_clave') }),
  /** La plataforma manda al correo un código de inicio de sesión; el robot lo lee de los buzones. */
  z.object({ tipo: z.literal('enviar_codigo') }),
  /**
   * Cliente que no renovó (lo hace NV ACCESS): PIN nuevo (sin PIN, el servidor inventa
   * uno), se cierran sus dispositivos y el perfil pasa a llamarse «Perfil N».
   * En Spotify: el robot restablece la contraseña con el enlace del correo (clave nueva
   * inventada por el servidor) y, si sale bien, el panel corta al cliente con esa clave.
   */
  z.object({
    tipo: z.literal('cortar_cliente'),
    nombreWeb: nombrePerfil,
    perfilId: uuidSchema,
    pin: pin.optional(),
  }),
  /** Cierra los dispositivos de ese perfil; sin perfil, los que no muestran ninguno. */
  z.object({ tipo: z.literal('cerrar_dispositivos'), nombreWeb: nombrePerfil.optional() }),
  /**
   * Activa la TV de un cliente con el «Código de la TV» de 8 números (el del QR de
   * disneyplus.com/begin). Lo hace NV ACCESS: entra a la cuenta, escribe el código y la
   * contraseña. `cliente` es solo para el historial.
   */
  z.object({
    tipo: z.literal('activar_tv'),
    // Disney+ y Netflix: 8 números. Prime Video: 6 letras y números («A72SGL»).
    codigo: z
      .string()
      .trim()
      .regex(
        /^(\d{8}|[A-Za-z0-9]{6})$/,
        'El código de la TV son 8 números (6 letras y números en Prime Video).',
      )
      .transform((c) => c.toUpperCase()),
    cliente: z.string().trim().max(60, 'El nombre del cliente es de máximo 60 letras.').optional(),
  }),
]);
export type PedirTareaRobotEntrada = z.infer<typeof pedirTareaRobotSchema>;

/**
 * Lo que pide NV ACCESS («NV Cuentas») con la llave de su PC. Igual que el panel, pero
 * al poner PIN se puede omitir: se usa el PIN guardado en el panel para ese perfil.
 */
export const pedirTareaPcSchema = z.union([
  pedirTareaRobotSchema,
  z.object({
    tipo: z.literal('poner_pin'),
    nombreWeb: nombrePerfil,
    perfilId: uuidSchema,
  }),
  /**
   * Spotify (solo NV ACCESS): activar o reactivar a un cliente. El robot une la cuenta del
   * cliente (correo y clave de miembro guardados en ese cupo) al plan de esta principal.
   */
  z.object({
    tipo: z.literal('unir_plan'),
    perfilId: uuidSchema,
    nombreWeb: nombrePerfil.optional(),
  }),
  /**
   * Flujo grabado en NV ACCESS (solo NV ACCESS): la PC repite en esta cuenta los pasos que
   * la persona grabó. El panel solo le da la cuenta (correo y clave, cifrados como siempre);
   * los pasos viven en NV ACCESS. `nombre` es el nombre del flujo, para la lista.
   */
  z.object({
    tipo: z.literal('flujo'),
    nombre: z
      .string()
      .trim()
      .min(1, 'Falta el nombre del flujo.')
      .max(80, 'El nombre del flujo es de máximo 80 letras.'),
  }),
]);
export type PedirTareaPcEntrada = z.infer<typeof pedirTareaPcSchema>;

/**
 * NV ACCESS pone en el panel la fecha de renovación que vio el robot (o la que escribe
 * la persona). Su revisión nunca la cambia sola: la persona decide con un botón.
 */
export const fechaCuentaPcSchema = z.object({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha va como AAAA-MM-DD.'),
});

/** Búsqueda de NV ACCESS: el correo exacto de la cuenta. */
export const buscarCuentaPcSchema = z.object({
  correo: z.string().trim().toLowerCase().email('Escribe el correo de la cuenta.').max(200),
});

/** Una cuenta del panel vista desde NV ACCESS (nunca la clave ni los PIN). */
export interface CuentaPcPublica extends CuentaRobotPublica {
  /** null si el servicio no es de una plataforma que sabe hacer el robot. */
  plataforma: PlataformaRobot | null;
  plan: string | null;
}

/**
 * NV ACCESS pide la lista de cuentas de una plataforma (para revisarlas todas desde la PC).
 * Con dominio, solo las de ese correo (p. ej. «serviciosnat.com»).
 */
export const listaCuentasPcSchema = z.object({
  plataforma: plataformaRobotSchema,
  dominio: z
    .string()
    .trim()
    .toLowerCase()
    .transform((d) => d.replace(/^@/, ''))
    .pipe(
      z
        .string()
        .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'Escribe el dominio, p. ej. serviciosnat.com.'),
    )
    .optional(),
});
export type ListaCuentasPcEntrada = z.infer<typeof listaCuentasPcSchema>;

/** Una fila de esa lista: nunca el correo completo, la clave ni los PIN. */
export interface CuentaListaPc {
  cuentaId: string;
  pista: string;
  servicio: string;
  /** «perfiles» (plan con perfiles o miembros) o «completa» (individual). */
  modo: 'perfiles' | 'completa';
  estadoCuenta: string;
  plan: string | null;
  facturaEn: string | null;
  /** De la última revisión que terminó: al_dia, caida, pausa… (null: nunca revisada). */
  situacion: string | null;
  revisadaEn: string | null;
  /** Ya tiene una revisión en espera o en curso. */
  enCola: boolean;
  /** Esa revisión pendiente (para cancelarla), o null. */
  tareaId: string | null;
}

/**
 * NV ACCESS cancela: una tarea (en cola o en curso), o todas las que están en cola
 * (de esas cuentas, o de esa plataforma, o todas).
 */
export const cancelarPcSchema = z.union([
  z.object({ tareaId: uuidSchema }).strict(),
  z
    .object({
      todas: z.literal(true),
      cuentaIds: z.array(uuidSchema).max(500).optional(),
      plataforma: plataformaRobotSchema.optional(),
    })
    .strict(),
]);
export type CancelarPcEntrada = z.infer<typeof cancelarPcSchema>;

/** NV ACCESS pone a revisar varias cuentas (las hace la PC una por una). */
export const revisarCuentasPcSchema = z.object({
  cuentaIds: z.array(uuidSchema).min(1, 'Elige al menos una cuenta.').max(500),
});

/** Varias cuentas a revisar de una vez (vacío: todas las de la plataforma). */
export const revisarPlataformaSchema = z.object({
  cuentaIds: z.array(uuidSchema).max(500).optional(),
});
export type RevisarPlataformaEntrada = z.infer<typeof revisarPlataformaSchema>;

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
  /** Análisis detallado que manda NV ACCESS al revisar. */
  informe?: InformeCuentaRobot;
}

export interface InformeCuentaRobot {
  /** Lo que «Revisar» corrigió en la web (o por qué no pudo). */
  correcciones?: string[];
  correo: string | null;
  plan: string | null;
  facturadoPor: string | null;
  /** «Visa ···· 2272» o «Movistar». Nunca el número completo. */
  metodoPago?: string | null;
  moneda?: string | null;
  /** Código de 2 letras (por la moneda; Movistar → CL). */
  pais?: string | null;
  dispositivos:
    | {
        tipo: string;
        lugar: string | null;
        perfil: string | null;
        cuando: string | null;
        actual: boolean;
      }[]
    | null;
  pines:
    | {
        nombre: string;
        estado: 'coincide' | 'distinto' | 'sin_pin_en_web' | 'sin_pin_en_panel' | 'no_se_pudo';
      }[]
    | null;
  /** Spotify: miembros del plan frente a los clientes del panel (enPanel null: titular o sin datos). */
  miembros?: { nombre: string; titular: boolean; enPanel: boolean | null }[];
  /** Spotify: «3/3 cuentas en uso». */
  cupos?: { usados: number; total: number } | null;
  /** Spotify: clientes del panel que no aparecen como miembros en la web. */
  faltanEnWeb?: string[];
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
    /** Nombre que debe tener en la plataforma: el cliente asignado o «Perfil N». */
    nombreWeb?: string;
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
  /** PCs vinculadas que hacen las tareas («Robot en tu PC»). */
  pcs: RobotPcPublico[];
  cuentas: CuentaRobotPublica[];
  /** Lo que el robot aprendió de las personas en esta plataforma. */
  aprendizajes: AprendizajeRobotPublico[];
}

// ── Robot en tu PC ──────────────────────────────────────────────────────────

/** Una PC vinculada. Nunca sale su llave. */
export interface RobotPcPublico {
  id: string;
  nombre: string;
  programa: ProgramaPc;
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
  programa: z.enum(PROGRAMAS_PC).default('nv_access'),
});
export type VincularPcEntrada = z.infer<typeof vincularPcSchema>;

/** La llave de la PC: se muestra una sola vez, al vincularla. */
export interface PcVinculada {
  id: string;
  nombre: string;
  programa: ProgramaPc;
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
  /**
   * País de la cuenta (2 letras, p. ej. «CO»), o null si el panel no lo sabe. NV ACCESS
   * enciende la NVPN en ese país antes de entrar a la plataforma.
   */
  pais?: string | null;
  /**
   * true: la clave se cambia con el enlace de restablecer, con la NVPN encendida en `pais`:
   * pedir el enlace en la web (sin entrar), POST tareas/:id/enlace hasta que llegue, abrirlo
   * y crear la clave de `datos.clave`. Ver CLAVE_POR_ENLACE.
   */
  porEnlace?: boolean;
  /** Clave nueva, PIN o nombres de perfil, según la tarea. */
  datos: {
    clave?: string;
    pin?: string;
    nombre?: string;
    nombreWeb?: string;
    codigo?: string;
    cliente?: string;
  };
  /**
   * PIN guardados en el panel (para entrar a un perfil con PIN). `numero` es la posición
   * del perfil en el panel: el perfil 1 del panel es el primero de la web, aunque en la
   * web tenga otro nombre (el del cliente).
   */
  pines: { nombre: string; pin: string; numero?: number }[];
  /**
   * Perfiles que la cuenta debe tener en la plataforma, en orden: el cliente asignado o
   * «Perfil N», con su PIN del panel (null si no tiene). «Revisar» corrige la web con esto.
   */
  perfiles?: { numero: number; nombre: string; pin: string | null }[];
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
  /** Análisis detallado que manda NV ACCESS (correo, quién cobra, dispositivos, PIN). */
  informe: z
    .object({
      correo: z.string().max(200).nullable(),
      plan: z.string().max(120).nullable(),
      facturadoPor: z.string().max(60).nullable(),
      metodoPago: z.string().max(60).nullable().optional(),
      moneda: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .nullable()
        .optional(),
      pais: z
        .string()
        .regex(/^[A-Z]{2}$/)
        .nullable()
        .optional(),
      dispositivos: z
        .array(
          z.object({
            tipo: z.string().max(80),
            lugar: z.string().max(120).nullable(),
            perfil: z.string().max(60).nullable(),
            cuando: z.string().max(80).nullable(),
            actual: z.boolean(),
          }),
        )
        .max(200)
        .nullable(),
      pines: z
        .array(
          z.object({
            nombre: z.string().max(60),
            estado: z.enum([
              'coincide',
              'distinto',
              'sin_pin_en_web',
              'sin_pin_en_panel',
              'no_se_pudo',
            ]),
          }),
        )
        .max(20)
        .nullable(),
      /** Spotify: miembros del plan frente a los clientes del panel (por nombre). */
      miembros: z
        .array(
          z.object({
            nombre: z.string().max(60),
            titular: z.boolean(),
            enPanel: z.boolean().nullable(),
          }),
        )
        .max(12)
        .optional(),
      /** Spotify: «3/3 cuentas en uso». */
      cupos: z
        .object({ usados: z.number().int().min(0).max(20), total: z.number().int().min(0).max(20) })
        .nullable()
        .optional(),
      /** Spotify: clientes del panel que no aparecen como miembros en la web. */
      faltanEnWeb: z.array(z.string().max(60)).max(12).optional(),
      /** Lo que «Revisar» corrigió en la web (o por qué no pudo). */
      correcciones: z.array(z.string().max(200)).max(30).optional(),
    })
    .optional(),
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
        .regex(/^\d{4,5}$/)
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
    /** Si el robot ya había entrado, la sesión se guarda igual: así no vuelve a iniciar sesión. */
    sesion: z.string().max(900_000).optional(),
  }),
]);
export type FinTareaPc = z.infer<typeof finTareaPcSchema>;

export const ayudaPcSchema = z.object({ mensaje: z.string().min(1).max(300) });
export const codigoPcSchema = z.object({ desde: z.string().datetime() });

/** Cuántas tareas a la vez hace una PC con NV ACCESS (cada una en su ventana). */
export const MAX_TAREAS_PC = 3;

/**
 * La PC pide trabajo diciendo qué tareas sigue haciendo. Sin cuerpo (programas viejos):
 * una sola tarea a la vez, como antes.
 */
export const tomarPcSchema = z.object({
  enCurso: z.array(z.string().uuid()).max(MAX_TAREAS_PC).optional(),
});
export const aprenderPcSchema = z.object({
  paso: z.string().min(1).max(80),
  texto: z.string().min(1).max(80),
});
