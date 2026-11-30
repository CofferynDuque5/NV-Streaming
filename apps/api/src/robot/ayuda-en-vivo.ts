import { Injectable } from '@nestjs/common';
import type { GestoAyuda, PantallaAyuda } from '@nv/shared';
import type { Page } from 'playwright-core';
import { ErrorApp } from '../comun/errores.js';

/** Cuánto espera el robot a que una persona lo ayude desde el panel. */
export const ESPERA_AYUDA_MS = 5 * 60_000;
/** Cada cuánto mira si ya se resolvió solo (p. ej. el captcha desapareció). */
const VIGILANCIA_MS = 1_500;

/** Cómo terminó la espera. */
export type FinAyuda = 'resuelto' | 'listo' | 'cancelado' | 'tiempo';

interface Pendiente {
  page: Page;
  mensaje: string;
  venceEn: number;
  fin: (f: FinAyuda) => void;
}

/**
 * «Ayuda en vivo»: cuando el robot encuentra algo que no sabe resolver (un captcha,
 * un código que no llegó, un botón que no encuentra), deja aquí su página. El panel
 * la ve como imagen y le manda clics y teclas, como si fuera la pantalla del navegador
 * del servidor. La persona pulsa «Listo» y el robot sigue, o «Cancelar» y se detiene.
 * Nada de esto (ni la imagen ni lo que se escribe) se guarda ni se escribe en registros.
 * La clave es el id de la tarea del robot.
 */
@Injectable()
export class AyudaEnVivo {
  private readonly pendientes = new Map<string, Pendiente>();
  /** Se pueden acortar en las pruebas. */
  espera = ESPERA_AYUDA_MS;
  vigilancia = VIGILANCIA_MS;

  /**
   * Espera a la persona. Termina cuando `resuelto` dice que sí dos veces seguidas
   * (la primera puede caer en plena recarga), cuando pulsa «Listo» o «Cancelar»,
   * o cuando se acaba el tiempo.
   */
  esperar(
    clave: string,
    page: Page,
    mensaje: string,
    resuelto?: () => Promise<boolean>,
    alEmpezar?: () => Promise<void> | void,
  ): Promise<FinAyuda> {
    const venceEn = Date.now() + this.espera;
    return new Promise<FinAyuda>((terminar) => {
      let hecho = false;
      const fin = (f: FinAyuda) => {
        if (hecho) return;
        hecho = true;
        if (this.pendientes.get(clave)?.page === page) this.pendientes.delete(clave);
        terminar(f);
      };
      this.pendientes.set(clave, { page, mensaje, venceEn, fin });
      void Promise.resolve(alEmpezar?.()).catch(() => undefined);
      void (async () => {
        let seguidas = 0;
        while (!hecho) {
          await new Promise((r) => setTimeout(r, this.vigilancia));
          if (hecho) return;
          if (page.isClosed()) return fin('cancelado');
          if (Date.now() >= venceEn) return fin('tiempo');
          if (!resuelto) continue;
          seguidas = (await resuelto().catch(() => false)) ? seguidas + 1 : 0;
          if (seguidas >= 2) return fin('resuelto');
        }
      })();
    });
  }

  hay(clave: string): boolean {
    return this.pendientes.has(clave);
  }

  mensaje(clave: string): string | null {
    return this.pendientes.get(clave)?.mensaje ?? null;
  }

  private pendiente(clave: string): Pendiente {
    const p = this.pendientes.get(clave);
    if (!p || p.page.isClosed()) {
      throw new ErrorApp(404, 'SIN_AYUDA', 'El robot ya no está esperando ayuda en esta tarea.');
    }
    return p;
  }

  async ver(clave: string): Promise<PantallaAyuda> {
    const p = this.pendiente(clave);
    const tam = p.page.viewportSize() ?? { width: 1366, height: 768 };
    // Si la página está cambiando (tras un clic), se reintenta un momento.
    let foto: Buffer | null = null;
    for (let i = 0; i < 4 && !foto; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400));
      if (p.page.isClosed()) break;
      foto = await p.page.screenshot({ type: 'jpeg', quality: 60 }).catch(() => null);
    }
    if (!foto) {
      this.pendiente(clave);
      throw new ErrorApp(409, 'PANTALLA_CARGANDO', 'La página está cargando. Espera un momento.');
    }
    return {
      imagen: `data:image/jpeg;base64,${foto.toString('base64')}`,
      ancho: tam.width,
      alto: tam.height,
      mensaje: p.mensaje,
      venceEn: new Date(p.venceEn).toISOString(),
    };
  }

  /** Clic, texto, tecla o rueda sobre la página; «Listo» o «Cancelar» terminan la espera. */
  async gesto(clave: string, g: GestoAyuda): Promise<PantallaAyuda | null> {
    const p = this.pendiente(clave);
    const tam = p.page.viewportSize() ?? { width: 1366, height: 768 };
    switch (g.tipo) {
      case 'listo':
        p.fin('listo');
        return null;
      case 'cancelar':
        p.fin('cancelado');
        return null;
      case 'clic':
        await p.page.mouse
          .click(
            Math.min(Math.round(g.x * tam.width), tam.width - 1),
            Math.min(Math.round(g.y * tam.height), tam.height - 1),
          )
          .catch(() => undefined);
        await new Promise((r) => setTimeout(r, 500));
        break;
      case 'texto':
        await p.page.keyboard.type(g.texto, { delay: 60 }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 300));
        break;
      case 'tecla':
        await p.page.keyboard.press(g.tecla).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 400));
        break;
      case 'rueda':
        await p.page.mouse.wheel(0, g.dy).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 300));
        break;
    }
    return this.ver(clave);
  }
}
