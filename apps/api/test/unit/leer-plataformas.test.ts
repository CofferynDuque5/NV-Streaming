import { describe, expect, it } from 'vitest';
import {
  claveNueva,
  codigoDelCorreo,
  compararPerfiles,
  esCorreoCodigo,
  fechaAplicable,
  leerCuenta,
  nombreEnPlataforma,
} from '../../src/robot/leer-plataformas.js';
import { limpiarNombrePerfil } from '../../src/robot/navegante.js';

describe('lectura de la cuenta de Disney+', () => {
  it('al día con plan y próxima facturación', () => {
    const l = leerCuenta(
      'disney',
      'Cuenta\nSuscripción\nDisney+ Premium (mensual)\nPróxima fecha de facturación: 5 de diciembre de 2026',
    );
    expect(l).toEqual({
      situacion: 'al_dia',
      plan: 'Disney+ Premium (mensual)',
      vencimiento: '2026-12-05',
    });
    expect(fechaAplicable(l)).toBe(true);
  });

  it('pago fallido no permite cambiar la fecha', () => {
    const l = leerCuenta(
      'disney',
      'Disney+ Estándar\nHay un problema con tu pago. Actualiza tu método de pago.\nPróximo pago: 01/12/2026',
    );
    expect(l.situacion).toBe('pago_fallido');
    expect(fechaAplicable(l)).toBe(false);
  });

  it('suscripción cancelada cuenta como caída', () => {
    expect(
      leerCuenta('disney', 'No tienes una suscripción activa. Reinicia tu suscripción').situacion,
    ).toBe('caida');
  });

  it('en inglés', () => {
    expect(
      leerCuenta('disney', 'Disney+ Premium\nYour next billing date is December 15, 2026'),
    ).toMatchObject({ situacion: 'al_dia', vencimiento: '2026-12-15' });
  });
});

describe('lectura de la cuenta de Prime Video', () => {
  it('membresía que se renueva', () => {
    expect(
      leerCuenta(
        'prime',
        'Tu cuenta\nMembresía de Prime Video\nTu membresía se renovará el 10 de diciembre de 2026.',
      ),
    ).toMatchObject({ situacion: 'al_dia', vencimiento: '2026-12-10' });
  });

  it('pausa y no miembro', () => {
    expect(leerCuenta('prime', 'Prime Video\nTu membresía está en pausa').situacion).toBe('pausa');
    expect(
      leerCuenta('prime', 'Únete a Prime y comienza tu prueba gratis de 30 días').situacion,
    ).toBe('caida');
  });
});

describe('perfiles de la web frente al panel', () => {
  const panel = [
    { perfilId: 'a', numero: 1, nombre: 'Ana', conPin: false },
    { perfilId: 'b', numero: 2, nombre: 'Luis', conPin: false },
    { perfilId: 'c', numero: 3, nombre: 'María', conPin: false },
  ];

  it('marca cada posición', () => {
    const r = compararPerfiles(panel, [
      { nombre: 'ana', conPin: null },
      { nombre: 'Pedro', conPin: null },
      { nombre: 'Maria', conPin: true },
      { nombre: 'Extra', conPin: null },
    ]);
    // Por nombre: Pedro y Extra sobran; Luis falta (va al final).
    expect(r.map((x) => x.resultado)).toEqual([
      'igual',
      'sobra_en_web',
      'pin_distinto',
      'sobra_en_web',
      'falta_en_web',
    ]);
    expect(r[4]!.panel?.nombre).toBe('Luis');
  });

  it('el nombre esperado es el del cliente asignado o «Perfil N» si está libre', () => {
    const conClientes = [
      {
        perfilId: 'a',
        numero: 1,
        nombre: 'Perfil 1',
        nombreWeb: nombreEnPlataforma({ numero: 1, cliente: 'Nacho Pérez' }),
        conPin: true,
      },
      {
        perfilId: 'b',
        numero: 2,
        nombre: 'Luis',
        nombreWeb: nombreEnPlataforma({ numero: 2, cliente: null }),
        conPin: true,
      },
      {
        perfilId: 'c',
        numero: 3,
        nombre: 'Perfil 3',
        nombreWeb: nombreEnPlataforma({ numero: 3 }),
        conPin: true,
      },
    ];
    const r = compararPerfiles(conClientes, [
      { nombre: 'Nacho', conPin: true },
      { nombre: 'Luis', conPin: true },
      { nombre: 'perfil 3', conPin: true },
    ]);
    expect(r.map((x) => x.resultado)).toEqual(['igual', 'sobra_en_web', 'igual', 'falta_en_web']);
    expect(r[3]!.panel?.nombre).toBe('Perfil 2');
  });

  it('no depende del orden en que la web muestra los perfiles', () => {
    const r = compararPerfiles(panel, [
      { nombre: 'Ana', conPin: null },
      { nombre: 'María', conPin: null },
      { nombre: 'Luis', conPin: null },
    ]);
    expect(r.map((x) => x.resultado)).toEqual(['igual', 'igual', 'igual']);
    expect(r.map((x) => x.panel?.numero)).toEqual([1, 3, 2]);
    expect(nombreEnPlataforma({ numero: 4, cliente: '  Ana  María ' })).toBe('Ana María');
  });

  it('falta en la web', () => {
    const r = compararPerfiles(panel, [{ nombre: 'Ana', conPin: null }]);
    expect(r.map((x) => x.resultado)).toEqual(['igual', 'falta_en_web', 'falta_en_web']);
  });

  it('limpia lo que dice el lector de pantalla', () => {
    expect(limpiarNombrePerfil('Perfil de Ana, bloqueado')).toEqual({
      nombre: 'Ana',
      conPin: true,
    });
    expect(limpiarNombrePerfil('Editar perfil Luis')).toEqual({ nombre: 'Luis', conPin: null });
  });
});

describe('correos con códigos', () => {
  it('reconoce el de Disney+ y el de Amazon', () => {
    expect(
      esCorreoCodigo(
        'disney',
        'Disney+ <disneyplus@trx.mail2.disneyplus.com>',
        'Tu código de acceso único para Disney+',
      ),
    ).toBe(true);
    expect(esCorreoCodigo('disney', 'Amazon <cuenta@amazon.com>', 'Tu código')).toBe(false);
    expect(
      esCorreoCodigo(
        'prime',
        'Amazon <account-update@amazon.com>',
        'Verificación de la cuenta de Amazon',
      ),
    ).toBe(true);
    // Spotify (robot de NV ACCESS): el código de inicio de sesión, y no el de otra plataforma.
    expect(
      esCorreoCodigo(
        'spotify',
        'Spotify <no-reply@spotify.com>',
        '482913 – Tu código de inicio de sesión',
      ),
    ).toBe(true);
    expect(esCorreoCodigo('spotify', 'Netflix <info@netflix.com>', 'Tu código')).toBe(false);
    expect(codigoDelCorreo('Tu código', 'Hola\nTu código es:\n482913\nVence en 15 minutos')).toBe(
      '482913',
    );
  });
});

describe('clave nueva', () => {
  it('tiene 12 letras con mayúscula, número y símbolo, y empieza con letra', () => {
    for (let i = 0; i < 50; i++) {
      const c = claveNueva((n) => Math.floor(Math.random() * n));
      expect(c).toHaveLength(12);
      expect(c).toMatch(/[A-Z]/);
      expect(c).toMatch(/[0-9]/);
      expect(c).toMatch(/[#@*!]/);
      expect(c[0]).toMatch(/[a-zA-Z]/);
    }
  });
});

describe('corte de Spotify', () => {
  it('la clave es una palabra, 5 números y @ o $', async () => {
    const { claveCorte } = await import('../../src/robot/leer-plataformas.js');
    for (let i = 0; i < 50; i++) {
      const c = claveCorte((n) => Math.floor(Math.random() * n));
      expect(c).toMatch(/^[A-Z][a-z]+\d{5}[@$]$/);
      expect(c.length).toBeGreaterThanOrEqual(10);
    }
  });
  it('solo da el enlace password-reset/complete de un correo de Spotify', async () => {
    const { enlaceRestablecerSpotify } =
      await import('../../src/robot/gestion-automatica.service.js');
    const html =
      '<a href="https://www.spotify.com/es/legal/privacy-policy/">Privacidad</a>' +
      '<a href="https://accounts.spotify.com/es-419/password-reset/complete?flow_ctx=abc&amp;utm=x">RESTABLECER CONTRASEÑA</a>';
    expect(enlaceRestablecerSpotify('Spotify <no-reply@spotify.com>', html, null)).toBe(
      'https://accounts.spotify.com/es-419/password-reset/complete?flow_ctx=abc&utm=x',
    );
    expect(enlaceRestablecerSpotify('Netflix <info@netflix.com>', html, null)).toBeNull();
    expect(
      enlaceRestablecerSpotify(
        'Spotify',
        null,
        'Pega https://accounts.spotify.com/password-reset/complete?x=1 en tu navegador',
      ),
    ).toBe('https://accounts.spotify.com/password-reset/complete?x=1');
    expect(
      enlaceRestablecerSpotify(
        'Spotify',
        '<a href="https://evil.com/password-reset/complete">x</a>',
        null,
      ),
    ).toBeNull();
  });
});

describe('Netflix: enlace para crear la contraseña nueva', () => {
  it('solo de correos de Netflix y solo netflix.com/password?g=…', async () => {
    const { enlaceRestablecerNetflix } =
      await import('../../src/robot/gestion-automatica.service.js');
    const html =
      '<a href="https://www.netflix.com/browse">Netflix</a>' +
      '<a href="https://www.netflix.com/password?g=AbC-123&amp;lkid=URL_PASSWORD">Restablecer contraseña</a>';
    expect(enlaceRestablecerNetflix('Netflix <info@account.netflix.com>', html, null)).toBe(
      'https://www.netflix.com/password?g=AbC-123&lkid=URL_PASSWORD',
    );
    expect(enlaceRestablecerNetflix('Spotify <no-reply@spotify.com>', html, null)).toBeNull();
    expect(
      enlaceRestablecerNetflix(
        'Netflix',
        null,
        'Abre https://www.netflix.com/ve-es/password?lnktrk=EVO&g=xyz en tu navegador',
      ),
    ).toBe('https://www.netflix.com/ve-es/password?lnktrk=EVO&g=xyz');
    // Sin el token «g» no sirve, y otro dominio tampoco.
    expect(
      enlaceRestablecerNetflix('Netflix', '<a href="https://www.netflix.com/password">x</a>', null),
    ).toBeNull();
    expect(
      enlaceRestablecerNetflix(
        'Netflix',
        '<a href="https://netflix.com.evil.io/password?g=1">x</a>',
        null,
      ),
    ).toBeNull();
  });
});

describe('País de la cuenta por su correo (para la NVPN)', () => {
  it('lee el país al final del correo, con «+» o sin él', async () => {
    const { paisDeCorreo } = await import('@nv/shared');
    expect(paisDeCorreo('diazlinda5873+adrian.salvadore2.ca@outlook.com')).toBe('CA');
    expect(paisDeCorreo('johnsonbrianna7102+japeiranoa2.pe@outlook.com')).toBe('PE');
    expect(paisDeCorreo('X+ana.DK@outlook.com')).toBe('DK');
    // Sin «+»: se lee igual del usuario (todas las cuentas del panel llevan el país así).
    expect(paisDeCorreo('lucas_cella.br@xuxaro.com')).toBe('BR');
    expect(paisDeCorreo('jo.de@gmail.com')).toBe('DE');
    // Debe terminar en «.xx» (dos letras): si no, no hay país.
    expect(paisDeCorreo('ana+juan.com@outlook.com')).toBeNull();
    expect(paisDeCorreo('michaeltar@hotmail.com')).toBeNull();
    expect(paisDeCorreo(null)).toBeNull();
  });
});

describe('Apple TV: correos del corte', () => {
  it('reconoce el código de inicio de sesión y el de verificar el correo (restablecer clave)', () => {
    expect(
      esCorreoCodigo('apple', 'Apple <no_reply@email.apple.com>', 'Your sign-in code for Apple TV'),
    ).toBe(true);
    expect(
      esCorreoCodigo('apple', 'Apple <appleid@id.apple.com>', 'Verify your email address'),
    ).toBe(true);
    expect(esCorreoCodigo('apple', 'Spotify <no-reply@spotify.com>', 'Your sign-in code')).toBe(
      false,
    );
  });
});

describe('ChatGPT: correos del corte', () => {
  it('reconoce los códigos de OpenAI (entrar, verificar y restablecer la clave)', () => {
    expect(
      esCorreoCodigo('chatgpt', 'OpenAI <noreply@tm.openai.com>', 'Tu código de ChatGPT es 482913'),
    ).toBe(true);
    expect(
      esCorreoCodigo('chatgpt', 'ChatGPT <noreply@tm.openai.com>', 'Your ChatGPT code is 482913'),
    ).toBe(true);
    expect(esCorreoCodigo('chatgpt', 'Apple <no_reply@email.apple.com>', 'Your sign-in code')).toBe(
      false,
    );
    expect(codigoDelCorreo('Tu código de ChatGPT es 482913', 'Ingresa este código')).toBe('482913');
  });
});
