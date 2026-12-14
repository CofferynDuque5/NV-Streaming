import { describe, expect, it } from 'vitest';
import { corteConClave } from '../../src/robot/gestion-automatica.service.js';

describe('Cortar cliente con contraseña nueva', () => {
  it('Spotify, Apple TV y ChatGPT cortan cambiando la clave; Disney+ y Prime con PIN', () => {
    expect(corteConClave('spotify')).toBe(true);
    expect(corteConClave('apple')).toBe(true);
    expect(corteConClave('chatgpt')).toBe(true);
    expect(corteConClave('disney')).toBe(false);
    expect(corteConClave('prime')).toBe(false);
  });
});
