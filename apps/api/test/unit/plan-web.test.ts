import { describe, expect, it } from 'vitest';
import { tipoPlanWeb } from '../../src/robot/gestion-automatica.service.js';

describe('plan que el robot guarda en el panel', () => {
  it('Disney+: Premium / Estándar', () => {
    expect(tipoPlanWeb('Disney+ Premium (mensual)', 'disney')).toBe('Premium');
    expect(tipoPlanWeb('Disney+ Estándar con anuncios', 'disney')).toBe('Estándar con anuncios');
  });

  it('Spotify: el nombre del plan los diferencia («Otro» en el panel)', () => {
    expect(tipoPlanWeb('Premium Platinum', 'spotify')).toBe('Platinum');
    expect(tipoPlanWeb('Premium Familiar', 'spotify')).toBe('Familiar');
    expect(tipoPlanWeb('Spotify Premium Duo', 'spotify')).toBe('Duo');
    expect(tipoPlanWeb('Premium Individual', 'spotify')).toBe('Individual');
    expect(tipoPlanWeb('Premium Standard', 'spotify')).toBe('Estándar');
    expect(tipoPlanWeb('Premium Estándar', 'spotify')).toBe('Estándar');
    expect(tipoPlanWeb('Premium Family', 'spotify')).toBe('Familiar');
    expect(tipoPlanWeb('Premium', 'spotify')).toBe('Premium');
    expect(tipoPlanWeb('Spotify Free', 'spotify')).toBeNull();
    expect(tipoPlanWeb(null, 'spotify')).toBeNull();
  });
});
