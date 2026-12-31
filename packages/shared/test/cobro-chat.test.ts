import { describe, expect, it } from 'vitest';
import {
  leerIntencionDePago,
  type MetodoChat,
  mensajeMetodos,
  mensajeMonto,
  metodosOfrecidos,
} from '../src/index.js';

const m = (id: string, nombre: string, moneda: MetodoChat['moneda']): MetodoChat => ({
  id,
  nombre,
  moneda,
  instrucciones: `Datos de ${nombre}`,
});
const METODOS = [
  m('zelle', 'Zelle', 'USD'),
  m('binance', 'Binance Pay', 'USD'),
  m('movil', 'Pago Móvil', 'VES'),
  m('cop', 'Transferencia bancaria', 'COP'),
];
const leer = (t: string, lista: MetodoChat[] | null = null) =>
  leerIntencionDePago(t, METODOS, lista);

describe('cobro por chat', () => {
  it.each([
    'Hola, ¿cómo puedo pagar?',
    'quiero renovar',
    '¿Cuánto debo?',
    'Buenas, me pasas los datos de pago',
    'métodos de pago',
    'Hola quiero renovar mi cuenta de Netflix',
  ])('pide pagar: %s', (t) => expect(leer(t)).toEqual({ tipo: 'metodos' }));

  it.each(['puedo pagar en bolívares?', 'cuánto es en Bs.', 'pago en bs', 'en bolívares'])(
    'detecta que paga en bolívares: %s',
    (t) => expect(leer(t)).toEqual({ tipo: 'moneda', moneda: 'VES' }),
  );

  it.each([
    ['te pago por pago movil', 'movil'],
    ['Zelle?', 'zelle'],
    ['quiero pagar con binance', 'binance'],
  ])('reconoce el método: %s', (t, id) =>
    expect(leer(t)).toEqual({ tipo: 'metodo', metodoId: id }),
  );

  it.each([
    'Ya pagué por pago móvil',
    'ya hice el pago móvil, te mando el capture',
    'Hola, no me entra Netflix',
    'me cobraron 500 bs de más',
    'este mes no voy a renovar',
    'quiero cancelar mi suscripción',
    'Gracias!',
    '2',
    'hola',
    'Mi primo que vive en Caracas me dijo que allá todo lo cobran en bolívares y que está muy caro',
  ])('no contesta y lo deja al equipo: %s', (t) => expect(leer(t)).toBeNull());

  it('el número vale solo como respuesta a la lista, aunque los métodos cambien de orden', () => {
    const lista = metodosOfrecidos(
      mensajeMetodos('Ana', ['NV Cine'], METODOS),
      [...METODOS].reverse(),
    );
    expect(lista.map((x) => x.id)).toEqual(['zelle', 'binance', 'movil', 'cop']);
    expect(leer('3', lista)).toEqual({ tipo: 'metodo', metodoId: 'movil' });
    expect(leer('la 1', lista)).toEqual({ tipo: 'metodo', metodoId: 'zelle' });
    expect(leer('9', lista)).toEqual({ tipo: 'metodos' });
  });

  it('el monto va en la moneda del método, con sus datos', () => {
    const t = mensajeMonto(
      METODOS[2]!,
      [{ concepto: 'NV Cine · Mensual', monto: '1250.00' }],
      '1250.00',
    );
    expect(t).toMatch(/Bs.*1\.250,00/);
    expect(t).toContain('Datos de Pago Móvil');
    expect(t).not.toContain('$');
  });
});
