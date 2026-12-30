import { describe, expect, it } from 'vitest';
import {
  ipPublica,
  ipVisitante,
  monedaDePais,
  paisDeCabeceras,
  paisValido,
  resolverUbicacion,
} from '../src/index.js';

describe('moneda de cada país', () => {
  it.each([
    ['PE', 'PEN'],
    ['pe', 'PEN'],
    ['VE', 'VES'],
    ['AR', 'ARS'],
    ['CO', 'COP'],
  ])('%s → %s', (pais, moneda) => expect(monedaDePais(pais)).toBe(moneda));

  it('usa euros solo donde el euro es la moneda', () => {
    const zonaEuro = 'AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' ');
    for (const pais of zonaEuro) expect(monedaDePais(pais), pais).toBe('EUR');
    for (const pais of ['GB', 'CH', 'SE', 'PL', 'NO', 'DK', 'CZ', 'HU', 'RO'])
      expect(monedaDePais(pais), pais).toBe('USD');
  });

  it('ningún otro país recibe euros ni la moneda de un vecino', () => {
    for (const pais of 'US MX CL EC BO PY UY BR PA SV GT HN NI CR DO CU PR CA CN JP AU'.split(' '))
      expect(monedaDePais(pais), pais).toBe('USD');
  });

  it('sin país conocido usa USD, nunca EUR', () => {
    for (const pais of [null, undefined, '', 'XX', 'T1', 'EU', 'AP', 'ZZ', 'PER', '1'])
      expect(monedaDePais(pais)).toBe('USD');
    expect(paisValido('constructor')).toBeNull();
  });
});

describe('país e IP de las cabeceras del proxy', () => {
  it('lee CF-IPCountry (también desde Headers) y descarta los comodines', () => {
    expect(paisDeCabeceras({ 'cf-ipcountry': 'PE' })).toBe('PE');
    expect(paisDeCabeceras(new Headers({ 'CF-IPCountry': 'pe' }))).toBe('PE');
    expect(paisDeCabeceras({ 'cf-ipcountry': 'XX' })).toBeNull();
    expect(paisDeCabeceras({ 'cf-ipcountry': 'XX', 'x-country-code': 'CO' })).toBe('CO');
  });

  it('el idioma del navegador no da un país', () => {
    for (const idioma of ['es-ES,es;q=0.9', 'en-US', 'es-PE', 'de-DE'])
      expect(paisDeCabeceras({ 'accept-language': idioma })).toBeNull();
  });

  it('toma la IP que fija Caddy y salta las internas de Docker', () => {
    expect(ipVisitante({ 'x-real-ip': '190.43.1.1', 'x-forwarded-for': '8.8.8.8' })).toBe(
      '190.43.1.1',
    );
    expect(ipVisitante({ 'x-forwarded-for': '172.18.0.1, 190.43.1.1' })).toBe('190.43.1.1');
    expect(ipVisitante({ 'x-real-ip': '172.18.0.1', 'cf-connecting-ip': '190.43.1.1' })).toBe(
      '190.43.1.1',
    );
    expect(ipVisitante({ 'x-real-ip': '127.0.0.1', 'x-forwarded-for': '10.0.0.4' })).toBeNull();
    expect(ipVisitante({})).toBeNull();
  });

  it('limpia puerto, corchetes y prefijo IPv4 en IPv6', () => {
    expect(ipPublica('::ffff:190.43.1.1')).toBe('190.43.1.1');
    expect(ipPublica('190.43.1.1:5123')).toBe('190.43.1.1');
    expect(ipPublica('[2800:200:e000::1]:443')).toBe('2800:200:e000::1');
    for (const ip of [
      '::1',
      '::',
      'fd00::1',
      'fe80::1',
      '100.64.0.1',
      '999.1.1.1',
      'hola',
      '',
      null,
    ])
      expect(ipPublica(ip)).toBeNull();
  });
});

describe('orden: elección, país y USD', () => {
  it('la elección de la persona gana al país', () => {
    expect(resolverUbicacion('PE', 'EUR')).toEqual({
      pais: 'PE',
      moneda: 'EUR',
      origen: 'eleccion',
    });
  });

  it('sin elección válida usa el país y, sin país, USD', () => {
    expect(resolverUbicacion('PE')).toEqual({ pais: 'PE', moneda: 'PEN', origen: 'conexion' });
    expect(resolverUbicacion('PE', 'no-es-moneda').moneda).toBe('PEN');
    expect(resolverUbicacion(null)).toEqual({
      pais: null,
      moneda: 'USD',
      origen: 'predeterminada',
    });
  });
});
