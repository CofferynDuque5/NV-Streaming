import { randomUUID } from 'node:crypto';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';

/**
 * El sistema actúa como el equipo, sin usuario: la auditoría queda sin actor y con
 * quién lo hizo en `agenteUsuario`. Solo para tareas automáticas, nunca para una
 * petición que llegue de fuera.
 */
export const authSistema = (): ContextoAuth =>
  ({
    usuario: { id: null, rol: 'admin' },
    sesion: null,
    pendiente: null,
  }) as unknown as ContextoAuth;

export const infoSistema = (agente: string): InfoCliente => ({
  ip: null,
  agenteUsuario: agente,
  idPeticion: randomUUID(),
});
