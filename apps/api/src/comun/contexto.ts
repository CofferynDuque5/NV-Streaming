import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import {
  COOKIE_MONEDA,
  ipPublica,
  ipVisitante,
  paisDeCabeceras,
  type Permiso,
  type PasoPendiente,
  resolverUbicacion,
  type Ubicacion,
} from '@nv/shared';
import type { FastifyRequest } from 'fastify';
import type { Sesion, Usuario } from '@nv/db';
import { paisDeIp } from '../ubicacion/pais-ip.js';

export interface ContextoAuth {
  usuario: Usuario;
  sesion: Sesion;
  pendiente: PasoPendiente | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: ContextoAuth;
  }
}

export const META_PUBLICA = 'nv:publica';
export const META_PERMITE_PENDIENTE = 'nv:permite-pendiente';
export const META_PERMISO = 'nv:permiso';
export const META_ORIGEN_EXTERNO = 'nv:origen-externo';
export const META_SIN_LICENCIA = 'nv:sin-licencia';

/** La ruta no requiere sesión. */
export const Publica = () => SetMetadata(META_PUBLICA, true);

/**
 * La ruta la llama un servidor externo (webhooks de pasarelas), no la web: no
 * exige la cabecera Origin. Solo para rutas públicas que verifican su propia firma.
 */
export const OrigenExterno = () => SetMetadata(META_ORIGEN_EXTERNO, true);

/**
 * La ruta funciona aunque la licencia de la instalación haya vencido (entrar, salir,
 * la cuenta propia y cargar la licencia nueva).
 */
export const PermiteSinLicencia = () => SetMetadata(META_SIN_LICENCIA, true);

/** La ruta acepta sesiones a las que aún les falta la verificación en dos pasos. */
export const PermitePendiente = () => SetMetadata(META_PERMITE_PENDIENTE, true);

/** La ruta exige este permiso (se comprueba con el rol leído de la base de datos). */
export const RequierePermiso = (permiso: Permiso) => SetMetadata(META_PERMISO, permiso);

/** Inyecta el contexto de autenticación de la petición. */
export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): ContextoAuth => {
  const peticion = ctx.switchToHttp().getRequest<FastifyRequest>();
  if (!peticion.auth) throw new Error('Auth() usado en una ruta pública.');
  return peticion.auth;
});

export interface InfoCliente {
  ip: string | null;
  agenteUsuario: string | null;
  idPeticion: string;
}

/** IP (ya resuelta según los proxies de confianza), navegador e id de la petición. */
export const Cliente = createParamDecorator((_: unknown, ctx: ExecutionContext): InfoCliente => {
  const p = ctx.switchToHttp().getRequest<FastifyRequest>();
  const ua = p.headers['user-agent'];
  return {
    ip: p.ip ?? null,
    agenteUsuario: typeof ua === 'string' ? ua.slice(0, 400) : null,
    idPeticion: String(p.id),
  };
});

/**
 * País de una petición: el que indica la CDN o, sin esa cabecera, el de su IP según la
 * base local. Null si no se puede saber.
 */
export function paisDePeticion(p: FastifyRequest): string | null {
  return paisDeCabeceras(p.headers) ?? paisDeIp(ipVisitante(p.headers) ?? ipPublica(p.ip) ?? null);
}

/**
 * País de la conexión y moneda sugerida (o la que eligió en el selector). Solo sirve para proponer valores por defecto: nunca para decisiones de seguridad.
 */
export const UbicacionVisitante = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Ubicacion => {
    const p = ctx.switchToHttp().getRequest<FastifyRequest>();
    return resolverUbicacion(paisDePeticion(p), p.cookies?.[COOKIE_MONEDA]);
  },
);
