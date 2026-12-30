import type { Prisma, TareaRobot } from '@nv/db';
import {
  type DiagnosticoRobot,
  type EstadoTareaRobot,
  type LecturaPlataforma,
  CLAVE_POR_ENLACE,
  paisDeCorreo,
  PLATAFORMAS_NV_ROBOT,
  PLATAFORMAS_ROBOT,
  type PedirTareaPcEntrada,
  type PedirTareaRobotEntrada,
  type PlataformaRobot,
  type ProgramaPc,
  type TareaRobotPublica,
  type TipoTareaRobot,
} from '@nv/shared';
import { esEnlaceClaveNetflix } from '../codigos/conector.service.js';
import { enlacesDe } from '../codigos/extraer.js';
import { iso } from '../comun/formato.js';
import { dia } from '../cuentas/cuentas-comun.js';

export const ctxDatos = (tareaId: string) => `robot:${tareaId}:datos`;

export const PENDIENTES: EstadoTareaRobot[] = ['en_cola', 'trabajando', 'esperando_ayuda'];

export const EN_CURSO: EstadoTareaRobot[] = ['trabajando', 'esperando_ayuda'];

export const esProgramaPc = (v: string): ProgramaPc =>
  v === 'nv_access' ? 'nv_access' : 'nv_robot';

/** Plataformas que puede tomar cada programa (NV Robot solo sabe Disney+ y Prime Video). */
export const plataformasDe = (programa: ProgramaPc): readonly string[] =>
  programa === 'nv_access' ? PLATAFORMAS_ROBOT : PLATAFORMAS_NV_ROBOT;

export type TareaConPc = TareaRobot & { robotPc?: { nombre: string } | null };

/** Cuántas tareas se muestran por cuenta. */
export const TAREAS_POR_CUENTA = 8;

/** Palabras del nombre del servicio que lo hacen de cada plataforma. */
export const NOMBRES_SERVICIO: Record<PlataformaRobot, string[]> = {
  disney: ['disney'],
  prime: ['prime', 'amazon'],
  netflix: ['netflix'],
  max: ['hbo', 'max'],
  paramount: ['paramount'],
  crunchyroll: ['crunchyroll'],
  vix: ['vix'],
  youtube: ['youtube'],
  apple: ['apple'],
  spotify: ['spotify'],
  chatgpt: ['chatgpt', 'openai'],
};

/**
 * Plataformas donde «Cortar cliente» cambia la contraseña de toda la cuenta (no hay PIN por
 * perfil): el panel corta primero con «Nueva contraseña» y el robot la pone en la web.
 */
export const CORTE_CON_CLAVE: readonly PlataformaRobot[] = ['spotify', 'apple', 'chatgpt'];

export const corteConClave = (p: string): boolean =>
  (CORTE_CON_CLAVE as readonly string[]).includes(p);

/**
 * «Cambiar contraseña» que NV ACCESS hace con el enlace de restablecer (Netflix): con la
 * NVPN encendida en el país de la cuenta, pide el enlace en la web, el panel se lo saca de
 * los buzones (POST tareas/:id/enlace) y la PC crea ahí la clave que inventó el panel.
 */
export const claveConEnlace = (p: string, tipo: string): boolean =>
  tipo === 'cambiar_clave' && (CLAVE_POR_ENLACE as readonly string[]).includes(p);

/** Qué servicios cuentan como cada plataforma (por el nombre del servicio). */
export function filtroServicio(plataforma: PlataformaRobot): Prisma.ServicioWhereInput {
  return {
    OR: NOMBRES_SERVICIO[plataforma].map((n) => ({
      nombre: { contains: n, mode: 'insensitive' as const },
    })),
  };
}

/** La plataforma del robot que corresponde a un servicio (por su nombre), o null. */
export function plataformaDeServicio(nombre: string): PlataformaRobot | null {
  const n = nombre.toLowerCase();
  // Primero las de nombre más específico («HBO Max» antes que algo con «max»).
  for (const p of PLATAFORMAS_ROBOT) if (NOMBRES_SERVICIO[p].some((w) => n.includes(w))) return p;
  return null;
}

export function detalleDe(e: PedirTareaRobotEntrada | PedirTareaPcEntrada): string | null {
  switch (e.tipo) {
    case 'crear_perfil':
      return e.nombre;
    case 'editar_perfil':
      return `${e.nombreWeb} → ${e.nombre}`;
    case 'borrar_perfil':
    case 'poner_pin':
    case 'quitar_pin':
    case 'cortar_cliente':
      return e.nombreWeb;
    case 'unir_plan':
      return e.nombreWeb ?? null;
    case 'flujo':
      return e.nombre;
    case 'cerrar_dispositivos':
      return e.nombreWeb ?? 'sin perfil';
    case 'activar_tv':
      return `${/^\d{8}$/.test(e.codigo) ? `${e.codigo.slice(0, 4)}-${e.codigo.slice(4)}` : e.codigo}${e.cliente ? ` · ${e.cliente}` : ''}`;
    default:
      return null;
  }
}

/**
 * Gestión automática: el equipo pide tareas y las hace el programa de una PC vinculada
 * (NV ACCESS o NV Robot), que las toma por /robot-pc. El servidor no entra a las
 * plataformas: guarda las tareas cifradas, se las da a una sola PC y anota el resultado.
 * Al revisar, si la cuenta está al día, actualiza la fecha de vencimiento en la web
 * (solo ese dato). Con pago fallido, pausa o caída no cambia nada: solo avisa.
 * Un cambio (clave, PIN, nombre de perfil) se guarda en el panel solo si el robot
 * confirma que se hizo en la plataforma, y se avisa a los clientes que lo usan.
 */
/** «Disney+ Premium (mensual)» → «Premium» (lo que se guarda como plan de la cuenta). */
export function tipoPlanWeb(plan: string | null): string | null {
  if (!plan) return null;
  if (/premium/i.test(plan)) return 'Premium';
  if (/est[aá]ndar|standard/i.test(plan))
    return /anuncio|ads/i.test(plan) ? 'Estándar con anuncios' : 'Estándar';
  if (/b[aá]sico|basic/i.test(plan)) return 'Básico';
  return null;
}

/** La fecha `desde` corrida de mes en mes hasta llegar a `hoy` o pasarla (AAAA-MM-DD). */
export function siguienteMes(desde: Date, hoy: string): string {
  const dia = desde.getUTCDate();
  let a = desde.getUTCFullYear();
  let m = desde.getUTCMonth();
  let f = '';
  for (let i = 0; i < 36; i++) {
    m++;
    if (m > 11) {
      m = 0;
      a++;
    }
    const ultimo = new Date(Date.UTC(a, m + 1, 0)).getUTCDate();
    f = new Date(Date.UTC(a, m, Math.min(dia, ultimo))).toISOString().slice(0, 10);
    if (f >= hoy) break;
  }
  return f;
}

/** El enlace de un correo de Spotify para crear la contraseña nueva, o null. */
export function enlaceRestablecerSpotify(
  de: string | null | undefined,
  html: string | null | undefined,
  texto: string | null | undefined,
): string | null {
  if (!/spotify/i.test(de ?? '')) return null;
  const enlaces = enlacesDe(html ?? null, texto ?? '');
  return (
    enlaces.find((u) =>
      /^https:\/\/accounts\.spotify\.com\/(?:[a-z0-9-]+\/)?password-reset\/complete\b/i.test(u),
    ) ?? null
  );
}

/** País de 2 letras (el que pone «Revisar» o Editar cuenta). */
export function paisValido(p: string | null | undefined): boolean {
  return !!p && /^[A-Za-z]{2}$/.test(p);
}

/**
 * El enlace de un correo de Netflix para crear la contraseña nueva, o null. Netflix lo manda
 * como https://www.netflix.com/password?g=… (a veces con idioma: /ve-es/password?g=…).
 */
export function enlaceRestablecerNetflix(
  de: string | null | undefined,
  html: string | null | undefined,
  texto: string | null | undefined,
): string | null {
  if (!/netflix/i.test(de ?? '')) return null;
  const enlaces = enlacesDe(html ?? null, texto ?? '');
  return enlaces.find((u) => esEnlaceClaveNetflix(u)) ?? null;
}

/** País para la NVPN: el del final del correo («….co@outlook.com») o el guardado en la cuenta. */
export function paisDeCuenta(correo: string, pais: string | null | undefined): string | null {
  return paisDeCorreo(correo) ?? (paisValido(pais) ? pais!.toUpperCase() : null);
}

export function tareaPublica(t: TareaConPc): TareaRobotPublica {
  return {
    id: t.id,
    tipo: t.tipo as TipoTareaRobot,
    estado: t.estado as EstadoTareaRobot,
    detalle: t.detalle,
    mensaje: t.mensaje,
    lectura: (t.lectura as LecturaPlataforma | null) ?? null,
    fechaAplicada: t.fechaAplicada,
    fechaAnterior: dia(t.fechaAnterior),
    diagnostico: (t.diagnostico as DiagnosticoRobot | null) ?? null,
    creadaEn: iso(t.creadoEn)!,
    terminadaEn: iso(t.terminadaEn),
    enPc: t.robotPc?.nombre ?? null,
  };
}
