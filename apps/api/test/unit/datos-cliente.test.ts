import { randomBytes } from 'node:crypto';
import type { DatoRequerido } from '@nv/shared';
import { describe, expect, it } from 'vitest';
import { Cifrador } from '../../src/comun/cripto.js';
import {
  abrirDatosPrivados,
  cifrarDatos,
  descifrarDatosSecretos,
  mudarDatos,
} from '../../src/comun/datos-cliente.js';

const c = new Cifrador(randomBytes(32));
const comun = { obligatorio: true, opciones: [], largo: null };
const pedidos: DatoRequerido[] = [
  { ...comun, clave: 'correo', etiqueta: 'Correo', tipo: 'correo' },
  { ...comun, clave: 'clave', etiqueta: 'Contraseña', tipo: 'clave' },
];
const claros = { correo: 'yo@correo.com', clave: 'Secreta123' };

describe('Datos que deja el cliente al comprar', () => {
  it('se cifran todos; los privados se abren solos y la contraseña sigue tapada', () => {
    const g = cifrarDatos(c, 'cliente-1', pedidos, claros);
    expect(JSON.stringify(g)).not.toMatch(/yo@correo|Secreta123/);
    const abiertos = abrirDatosPrivados(c, 'cliente-1', g);
    expect(abiertos['correo']).toBe('yo@correo.com');
    expect(abiertos['clave']).toMatch(/^nv-cifrado:/);
    expect(descifrarDatosSecretos(c, 'cliente-1', g)).toEqual(claros);
  });

  it('un valor copiado a otro cliente no se puede abrir', () => {
    const g = cifrarDatos(c, 'cliente-1', pedidos, claros);
    expect(() => abrirDatosPrivados(c, 'cliente-2', g)).toThrow();
  });

  it('lo guardado en claro antes del cifrado se sigue leyendo', () => {
    expect(abrirDatosPrivados(c, 'cliente-1', { correo: 'viejo@correo.com', n: 3 })).toEqual({
      correo: 'viejo@correo.com',
    });
  });

  it('al pasar la suscripción a otro cliente, los datos lo acompañan', () => {
    const g = cifrarDatos(c, 'cliente-1', pedidos, claros);
    const mudados = mudarDatos(c, g, 'cliente-1', 'cliente-2');
    expect(descifrarDatosSecretos(c, 'cliente-2', mudados!)).toEqual(claros);
    expect(mudarDatos(c, null, 'cliente-1', 'cliente-2')).toBeNull();
  });
});
