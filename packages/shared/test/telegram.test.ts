import { describe, expect, it } from 'vitest';
import { AUTOMATIZACIONES, TIPOS_AUTOMATIZACION } from '../src/automatizaciones.js';
import { conectarTelegramSchema, enlaceBotTelegram } from '../src/telegram.js';

describe('Telegram', () => {
  it('acepta el token de BotFather, aunque venga con espacios, y rechaza lo demás', () => {
    const token = `123456789:${'A'.repeat(35)}`;
    expect(conectarTelegramSchema.parse({ token: ` ${token} ` }).token).toBe(token);
    for (const malo of ['', '@MiBot', '123456789:corto', `${token}/getMe`]) {
      expect(conectarTelegramSchema.safeParse({ token: malo }).success).toBe(false);
    }
  });

  it('arma el enlace del bot, con o sin vínculo', () => {
    expect(enlaceBotTelegram('NVBot')).toBe('https://t.me/NVBot');
    expect(enlaceBotTelegram('NVBot', 'abc')).toBe('https://t.me/NVBot?start=abc');
  });

  it('todo lo que sale por WhatsApp puede salir por Telegram', () => {
    for (const t of TIPOS_AUTOMATIZACION) {
      const canales = AUTOMATIZACIONES[t].canales as readonly string[];
      expect(canales.includes('telegram'), t).toBe(canales.includes('whatsapp'));
    }
  });
});
