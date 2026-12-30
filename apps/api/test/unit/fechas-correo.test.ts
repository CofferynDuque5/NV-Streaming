import { describe, expect, it } from 'vitest';
import { fechaDe } from '../../src/codigos/fechas-correo.js';

describe('fechas', () => {
  it('entiende formatos en español e inglés', () => {
    expect(fechaDe('Tu próxima factura es de US$ 10,99 el 5/12/26.', true)).toBe('2026-12-05');
    expect(fechaDe('Your next bill is for $16.99 on 12/5/26.', false)).toBe('2026-12-05');
    expect(fechaDe('Se renovará el 15 de diciembre de 2026', true)).toBe('2026-12-15');
    expect(fechaDe('Renews on December 15, 2026', false)).toBe('2026-12-15');
    expect(fechaDe('Próximo pago: 3 ene. 2027', true)).toBe('2027-01-03');
    expect(fechaDe('Vence 2026-12-20', true)).toBe('2026-12-20');
    // Si el primer número pasa de 12, es el día aunque el texto esté en inglés.
    expect(fechaDe('Next payment 25/12/2026', false)).toBe('2026-12-25');
    expect(fechaDe('Sin fecha', true)).toBeNull();
    expect(fechaDe('31/02/2026', true)).toBeNull();
  });
});
