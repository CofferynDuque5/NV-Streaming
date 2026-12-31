import { describe, expect, it, vi } from 'vitest';
import { ErrorTelegram, negritasDeTelegram, TelegramApi } from '../../src/avisos/telegram-api.js';
import { TelegramBotService } from '../../src/avisos/telegram-bot.service.js';

const TOKEN = '123456789:AAEtokenDePruebaQueNoExisteEnTelegram00';
const responde = (cuerpo: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(cuerpo), { status }));

const fallo = (p: Promise<unknown>) => p.then(() => null).catch((e: unknown) => e as ErrorTelegram);

describe('API de Telegram', () => {
  it('ningún error muestra el token, tampoco los de la red', async () => {
    const red = new TelegramApi(TOKEN, (url) => Promise.reject(new Error(`falló ${url}`)));
    const e = await fallo(red.yo());
    expect(e).toBeInstanceOf(ErrorTelegram);
    expect(`${e?.message} ${e?.stack} ${String(e?.cause)}`).not.toContain(TOKEN);

    const malo = new TelegramApi(TOKEN, () =>
      responde({ ok: false, error_code: 401, description: 'Unauthorized' }, 401),
    );
    expect((await fallo(malo.yo()))?.message).toBe('Telegram no reconoce el token del bot.');
  });

  it('dice cuánto hay que esperar cuando Telegram pone un límite', async () => {
    const api = new TelegramApi(TOKEN, () =>
      responde({
        ok: false,
        error_code: 429,
        description: 'Too Many Requests',
        parameters: { retry_after: 7 },
      }),
    );
    const e = await fallo(api.enviarTexto({ chatId: '1', texto: 'Hola' }));
    expect(e).toMatchObject({ codigo: 429, esperarSegundos: 7 });
  });

  it('convierte las negritas de WhatsApp y deja los demás asteriscos', () => {
    expect(negritasDeTelegram('Total: *Bs 40*, vence *hoy*.')).toEqual({
      texto: 'Total: Bs 40, vence hoy.',
      negritas: [
        { offset: 7, length: 5 },
        { offset: 20, length: 3 },
      ],
    });
    expect(negritasDeTelegram('2*3*4 y a * b')).toEqual({ texto: '2*3*4 y a * b', negritas: [] });
  });
});

describe('escucha del bot', () => {
  const servicio = () =>
    new TelegramBotService(
      ...([{}, {}, {}, {}, {}] as unknown as ConstructorParameters<typeof TelegramBotService>),
    );

  it('confirma lo recibido y sigue desde ahí', async () => {
    const corte = new AbortController();
    const desdes: (number | null)[] = [];
    const recibidas: number[] = [];
    const s = servicio();
    s.atender({
      recibir: (n) => {
        recibidas.push(n.update_id);
        return Promise.resolve();
      },
    });
    const api = new TelegramApi(TOKEN);
    vi.spyOn(api, 'novedades').mockImplementation((desde) => {
      desdes.push(desde);
      if (desde === null) return Promise.resolve([{ update_id: 5 }, { update_id: 6 }]);
      corte.abort();
      return Promise.resolve([]);
    });
    await s.escuchar(api, corte.signal);
    expect(recibidas).toEqual([5, 6]);
    expect(desdes).toEqual([null, 7]);
  });

  it('con el token revocado deja de preguntar', async () => {
    const api = new TelegramApi(TOKEN);
    const novedades = vi
      .spyOn(api, 'novedades')
      .mockRejectedValue(new ErrorTelegram('Telegram no reconoce el token del bot.', 401));
    await servicio().escuchar(api, new AbortController().signal);
    expect(novedades).toHaveBeenCalledTimes(1);
  });
});
