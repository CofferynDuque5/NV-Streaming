import type { DatoRequerido } from '@nv/shared';
import type { Cifrador } from './cripto.js';

/**
 * Datos que el cliente escribe al comprar (ID de jugador, correo de su cuenta…).
 * Todos se guardan cifrados con AES-256-GCM, atados al cliente y al dato. Hay dos
 * niveles, según el prefijo con el que se guardan:
 *  · `nv-cifrado:` los de tipo «clave» (la contraseña de su cuenta). En pantalla
 *    salen tapados y solo los ve el equipo con permiso para revelar credenciales.
 *  · `nv-privado:` el resto (correo de su cuenta, ID de jugador…). Cifrados en la
 *    base y en las copias, pero visibles para quien ya puede ver la suscripción.
 * Lo guardado antes de esto en claro se sigue leyendo; `ProteccionDatosService` lo
 * cifra al arrancar.
 */
export const PREFIJO_CIFRADO = 'nv-cifrado:';
export const PREFIJO_PRIVADO = 'nv-privado:';

/** Contexto (AAD) de un dato: el valor cifrado no sirve en otro cliente ni en otro campo. */
export const contextoDato = (clienteId: string, clave: string) =>
  `dato-cliente:${clienteId}:${clave}`;

export const esDatoCifrado = (v: string) => v.startsWith(PREFIJO_CIFRADO);

/** Cifra todo lo que escribió el cliente, con el nivel que toca a cada dato. */
export function cifrarDatos(
  cifrador: Cifrador,
  clienteId: string,
  pedidos: DatoRequerido[],
  valores: Record<string, string>,
): Record<string, string> {
  const secretos = new Set(pedidos.filter((d) => d.tipo === 'clave').map((d) => d.clave));
  return Object.fromEntries(
    Object.entries(valores).map(([clave, v]) => [
      clave,
      (secretos.has(clave) ? PREFIJO_CIFRADO : PREFIJO_PRIVADO) +
        cifrador.cifrar(v, contextoDato(clienteId, clave)),
    ]),
  );
}

/** Abre los datos privados; los secretos (la contraseña) siguen cifrados. */
export function abrirDatosPrivados(
  cifrador: Cifrador,
  clienteId: string,
  guardados: unknown,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(valoresDeDatos(guardados)).map(([clave, v]) => [
      clave,
      v.startsWith(PREFIJO_PRIVADO)
        ? cifrador.descifrar(v.slice(PREFIJO_PRIVADO.length), contextoDato(clienteId, clave))
        : v,
    ]),
  );
}

/** Abre todo, también la contraseña: solo para quien tiene permiso y queda en auditoría. */
export function descifrarDatosSecretos(
  cifrador: Cifrador,
  clienteId: string,
  valores: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(abrirDatosPrivados(cifrador, clienteId, valores)).map(([clave, v]) => [
      clave,
      esDatoCifrado(v)
        ? cifrador.descifrar(v.slice(PREFIJO_CIFRADO.length), contextoDato(clienteId, clave))
        : v,
    ]),
  );
}

/**
 * Datos de una suscripción que pasa a otro cliente: el cifrado está atado al
 * cliente, así que se vuelve a hacer para el nuevo. Nulo si no había datos.
 */
export function mudarDatos(
  cifrador: Cifrador,
  guardados: unknown,
  deClienteId: string,
  aClienteId: string,
): Record<string, string> | null {
  const valores = Object.entries(valoresDeDatos(guardados));
  if (valores.length === 0) return null;
  return Object.fromEntries(
    valores.map(([clave, v]) => {
      const prefijo = [PREFIJO_CIFRADO, PREFIJO_PRIVADO].find((p) => v.startsWith(p));
      if (!prefijo) return [clave, v];
      const claro = cifrador.descifrar(v.slice(prefijo.length), contextoDato(deClienteId, clave));
      return [clave, prefijo + cifrador.cifrar(claro, contextoDato(aClienteId, clave))];
    }),
  );
}

/** Solo los valores {clave: texto} guardados (lo demás se ignora). */
export function valoresDeDatos(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).filter(
      (e): e is [string, string] => typeof e[1] === 'string',
    ),
  );
}
