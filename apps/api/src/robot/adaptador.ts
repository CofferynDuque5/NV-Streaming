import type { DiagnosticoRobot, PerfilWeb, PlataformaRobot } from '@nv/shared';
import type { Navegante } from './navegante.js';

/** Lo que el robot sabe de la cuenta en la que trabaja. */
export interface DatosCuenta {
  correo: string;
  clave: string;
  /** Código que mandó la plataforma desde `desde` (buzones o proveedor). null si no llegó. */
  pedirCodigo: (desde: Date) => Promise<string | null>;
  /**
   * PIN guardado en el panel para el perfil con ese nombre (se descifra solo cuando la
   * plataforma lo pide para entrar al perfil). null si el perfil no tiene PIN guardado.
   */
  pinDe?: (nombre: string) => Promise<string | null>;
}

/** Lo que el robot copió de la cuenta (texto crudo: lo interpreta leer-plataformas). */
export interface PaginasCuenta {
  textoCuenta: string;
  perfiles: PerfilWeb[] | null;
  dispositivos: number | null;
  /** Lo que vio en la página de la suscripción (para «Lo que vio»). */
  vista?: DiagnosticoRobot | null;
}

/**
 * Lo que sabe hacer el robot en cada plataforma. Cada paso que no encuentra lo
 * pide a la persona por la ayuda en vivo, así que una página distinta no lo tumba.
 * Cada método deja la sesión iniciada y lanza ErrorCuenta si algo sale mal.
 */
export interface AdaptadorPlataforma {
  plataforma: PlataformaRobot;
  nombre: string;
  entrar(n: Navegante, d: DatosCuenta): Promise<void>;
  leer(n: Navegante, d: DatosCuenta): Promise<PaginasCuenta>;
  perfiles(n: Navegante, d: DatosCuenta): Promise<PerfilWeb[]>;
  cambiarClave(n: Navegante, d: DatosCuenta, nueva: string): Promise<void>;
  cerrarSesiones(n: Navegante, d: DatosCuenta): Promise<void>;
  crearPerfil(n: Navegante, d: DatosCuenta, nombre: string): Promise<void>;
  editarPerfil(n: Navegante, d: DatosCuenta, actual: string, nuevo: string): Promise<void>;
  borrarPerfil(n: Navegante, d: DatosCuenta, nombre: string): Promise<void>;
  ponerPin(n: Navegante, d: DatosCuenta, nombre: string, pin: string): Promise<void>;
  quitarPin(n: Navegante, d: DatosCuenta, nombre: string): Promise<void>;
}

/** Expresión que reconoce exactamente ese nombre de perfil (sin importar mayúsculas). */
export function nombreExacto(nombre: string): RegExp {
  const e = nombre.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `^\\s*(editar\\s+(el\\s+)?(perfil\\s+)?(de\\s+)?|perfil\\s+(de\\s+)?|edit\\s+(profile\\s+)?)?${e}\\b`,
    'i',
  );
}
