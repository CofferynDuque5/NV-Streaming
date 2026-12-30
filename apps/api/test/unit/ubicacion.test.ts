import { describe, expect, it } from 'vitest';
import { paisDeIp } from '../../src/ubicacion/pais-ip.js';

describe('país por IP con la base local', () => {
  it.each([
    ['190.43.1.1', 'PE'],
    ['190.117.10.10', 'PE'],
    // Bloques de Estados Unidos reasignados a proveedores de Perú y Venezuela.
    ['38.250.128.1', 'PE'],
    ['38.41.1.1', 'VE'],
    ['2800:200:e000::1', 'PE'],
    ['190.202.1.1', 'VE'],
    ['181.46.1.1', 'AR'],
    ['181.49.1.1', 'CO'],
    ['80.58.61.250', 'ES'],
    ['187.188.1.1', 'MX'],
    ['200.86.1.1', 'CL'],
    ['8.8.8.8', 'US'],
    ['::ffff:190.43.1.1', 'PE'],
  ])('%s → %s', (ip, pais) => expect(paisDeIp(ip)).toBe(pais));

  it('no ubica direcciones internas, inválidas o vacías', () => {
    for (const ip of ['127.0.0.1', '172.18.0.3', '10.0.0.1', '::1', 'fd00::1', 'hola', '', null])
      expect(paisDeIp(ip)).toBeNull();
  });
});
