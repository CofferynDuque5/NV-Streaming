import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { CaptchaSpotifyVista, TeclaCaptchaSpotify } from '@nv/shared';
import type { Page } from 'playwright-core';
import { hayCaptcha } from './robot-spotify.js';

/** Cuánto espera el robot a que alguien resuelva el captcha desde el panel. */
export const ESPERA_CAPTCHA_MS = 5 * 60_000;
/** Cada cuánto mira si el captcha ya se resolvió. */
const VIGILANCIA_MS = 1_500;

interface Pendiente {
  page: Page;
  venceEn: number;
}

/**
 * Captchas de Spotify que esperan a una persona. El robot deja aquí su página;
 * el panel la ve como imagen y le manda clics y teclas, como si fuera la pantalla
 * del navegador del servidor. Nada de esto se guarda ni se escribe en registros.
 */
@Injectable()
export class CaptchasSpotify {
  private readonly pendientes = new Map<string, Pendiente>();
  /** Se puede acortar en las pruebas. */
  espera = ESPERA_CAPTCHA_MS;
  vigilancia = VIGILANCIA_MS;

  /** true cuando la página ya no muestra captcha; false si se acabó el tiempo. */
  async esperar(cuentaId: string, page: Page): Promise<boolean> {
    const venceEn = Date.now() + this.espera;
    this.pendientes.set(cuentaId, { page, venceEn });
    try {
      let libres = 0;
      while (Date.now() < venceEn && !page.isClosed()) {
        await new Promise((r) => setTimeout(r, this.vigilancia));
        // Dos miradas seguidas sin captcha: la primera puede caer en plena recarga.
        libres = (await hayCaptcha(page).catch(() => true)) ? 0 : libres + 1;
        if (libres >= 2) return true;
      }
      return false;
    } finally {
      if (this.pendientes.get(cuentaId)?.page === page) this.pendientes.delete(cuentaId);
    }
  }

  hay(cuentaId: string): boolean {
    return this.pendientes.has(cuentaId);
  }

  private pendiente(cuentaId: string): Pendiente {
    const p = this.pendientes.get(cuentaId);
    if (!p || p.page.isClosed()) {
      throw new NotFoundException({
        codigo: 'SIN_CAPTCHA',
        mensaje: 'Esa cuenta no está esperando un captcha.',
      });
    }
    return p;
  }

  async ver(cuentaId: string): Promise<CaptchaSpotifyVista> {
    const p = this.pendiente(cuentaId);
    const tam = p.page.viewportSize() ?? { width: 1366, height: 768 };
    // Si la página está cambiando (tras un clic), se reintenta un momento.
    let foto: Buffer | null = null;
    for (let i = 0; i < 4 && !foto; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400));
      if (p.page.isClosed()) break;
      foto = await p.page.screenshot({ type: 'jpeg', quality: 60 }).catch(() => null);
    }
    if (!foto) {
      if (!this.pendientes.has(cuentaId) || p.page.isClosed()) this.pendiente(cuentaId);
      throw new ConflictException({
        codigo: 'CAPTCHA_CARGANDO',
        mensaje: 'La página está cargando. Espera un momento.',
      });
    }
    return {
      imagen: `data:image/jpeg;base64,${foto.toString('base64')}`,
      ancho: tam.width,
      alto: tam.height,
      venceEn: new Date(p.venceEn).toISOString(),
    };
  }

  async clic(cuentaId: string, x: number, y: number): Promise<CaptchaSpotifyVista> {
    const p = this.pendiente(cuentaId);
    const tam = p.page.viewportSize() ?? { width: 1366, height: 768 };
    await p.page.mouse
      .click(Math.min(Math.max(x, 0), tam.width - 1), Math.min(Math.max(y, 0), tam.height - 1))
      .catch(() => undefined);
    await new Promise((r) => setTimeout(r, 500));
    return this.ver(cuentaId);
  }

  async teclas(
    cuentaId: string,
    e: { texto?: string | undefined; tecla?: TeclaCaptchaSpotify | undefined },
  ): Promise<CaptchaSpotifyVista> {
    const p = this.pendiente(cuentaId);
    if (e.texto) await p.page.keyboard.type(e.texto, { delay: 60 }).catch(() => undefined);
    if (e.tecla) await p.page.keyboard.press(e.tecla).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 400));
    return this.ver(cuentaId);
  }

  async rueda(cuentaId: string, dy: number): Promise<CaptchaSpotifyVista> {
    const p = this.pendiente(cuentaId);
    await p.page.mouse.wheel(0, dy).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    return this.ver(cuentaId);
  }
}
