import type { Prisma, PrismaClient } from '@nv/db';
import type { EstadoSuscripcion } from '@nv/shared';
import type { ContextoAuth } from '../comun/contexto.js';
import { Errores } from '../comun/errores.js';

export type Tx = Prisma.TransactionClient;

/** Cuántas veces por hora una persona puede ver credenciales (frena la extracción masiva). */
export const LIMITE_REVELAR_CUENTA = { maximo: 30, ventanaSegundos: 3600 };

/** El límite de ver datos de cuentas no aplica al rol admin (regla de Valeryn, 24-12-2026). */
export const sinLimiteRevelar = (auth: ContextoAuth) => auth.usuario.rol === 'admin';

/** Suscripciones que ya no usan su perfil: conviene liberarlo. */
export const TERMINADAS: readonly EstadoSuscripcion[] = ['vencida', 'cancelada'];

export const CONTEXTO_HUELLA_USUARIO = 'cuenta:usuario';

export const contextoUsuario = (id: string) => `cuenta:${id}:usuario`;

export const contextoClave = (id: string) => `cuenta:${id}:clave`;

export const contextoPin = (perfilId: string) => `perfil:${perfilId}:pin`;

export const contextoMiembro = (perfilId: string) => `perfil:${perfilId}:miembro`;

export const contextoClaveMiembro = (perfilId: string) => `perfil:${perfilId}:clave_miembro`;

/** Correo o usuario tal como se compara: sin espacios y en minúsculas. */
export const normalizarUsuario = (u: string) => u.trim().toLowerCase();

/** Texto de la huella propia que llevan las cuentas repetidas que trae el Gestor. */
export const huellaRepetidaGestor = (usuario: string, origenId: string) =>
  `${usuario}\u0000gestor:${origenId}`;

/** «ma•••@gmail.com» o «ma•••»: basta para reconocerla sin mostrar el correo. */
export function pistaUsuario(usuario: string): string {
  const u = usuario.trim();
  const arroba = u.lastIndexOf('@');
  const local = arroba > 0 ? u.slice(0, arroba) : u;
  const inicio = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));
  return arroba > 0 ? `${inicio}•••${u.slice(arroba)}` : `${inicio}•••`;
}

/** «AAAA-MM-DD» de una columna DATE. */
export const dia = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export const fechaODb = (d: string | null | undefined) =>
  d === undefined ? undefined : d === null ? null : new Date(`${d}T00:00:00Z`);

export async function perfilDeCuenta(tx: Tx | PrismaClient, cuentaId: string, perfilId: string) {
  const p = await tx.perfilCuenta.findFirst({
    where: { id: perfilId, cuentaId },
    include: {
      cuenta: {
        select: { servicioId: true, estado: true, servicio: { select: { nombre: true } } },
      },
    },
  });
  if (!p) throw Errores.noEncontrado('El perfil');
  return p;
}
