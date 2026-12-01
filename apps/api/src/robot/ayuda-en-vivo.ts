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
  /** Recibe el texto de cada botón o enlace que pulsa la persona (para aprender). */
  alPulsar?: (texto: string) => void;
}

/** Una tarea que se puede mirar en vivo mientras el robot trabaja. */
interface Activa {
  page: Page;
  /** Qué está haciendo ahora («Buscando «Cuenta»», «Abriendo disneyplus.com/…»). */
  paso: string;
  /** La persona pidió el control: el robot se detiene en su siguiente paso. */
  control: boolean;
  /** Con qué IP sale el robot (se muestra siempre arriba de la pantalla). */
  salida?: string;
}

/**
 * Texto del botón o enlace bajo el punto (x, y), si parece un botón (no un correo,
 * una clave ni un número largo). Es lo que el robot aprende para la próxima vez.
 */
async function textoPulsado(page: Page, x: number, y: number): Promise<string | null> {
  const t = await page
    .evaluate(
      ([px, py]) => {
        interface Nodo {
          closest?: (s: string) => Nodo | null;
          getAttribute(n: string): string | null;
          innerText?: string;
        }
        const doc = (
          globalThis as unknown as {
            document: { elementFromPoint(x: number, y: number): Nodo | null };
          }
        ).document;
        const b = doc
          .elementFromPoint(px!, py!)
          ?.closest?.(
            'button, a, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"]',
          );
        return b ? (b.innerText || b.getAttribute('aria-label') || '').trim() : '';
      },
      [x, y],
    )
    .catch(() => '');
  const limpio = (t.split('\n')[0] ?? '').replace(/\s+/g, ' ').trim();
  if (limpio.length < 2 || limpio.length > 60) return null;
  if (/@|\d{4,}|https?:/i.test(limpio)) return null;
  return limpio;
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
  private readonly activas = new Map<string, Activa>();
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
    alPulsar?: (texto: string) => void,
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
      this.pendientes.set(clave, { page, mensaje, venceEn, fin, alPulsar });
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

  // ── En vivo ───────────────────────────────────────────────────────────────

  /** El robot empezó a trabajar en la tarea: desde ahora se puede mirar en vivo. */
  registrar(clave: string, page: Page) {
    this.activas.set(clave, { page, paso: 'Abriendo el navegador…', control: false });
  }

  quitar(clave: string, page: Page) {
    if (this.activas.get(clave)?.page === page) this.activas.delete(clave);
  }

  /** Lo que el robot está haciendo ahora (se muestra arriba de la pantalla en vivo). */
  paso(clave: string, texto: string) {
    const a = this.activas.get(clave);
    if (a) a.paso = texto.slice(0, 160);
  }

  /** Con qué IP sale el robot en esta tarea. */
  salida(clave: string, texto: string) {
    const a = this.activas.get(clave);
    if (a) a.salida = texto.slice(0, 120);
  }

  /** ¿La persona pidió el control? (Lo consume: el robot se lo da una vez.) */
  tomarControl(clave: string): boolean {
    const a = this.activas.get(clave);
    if (!a?.control) return false;
    a.control = false;
    return true;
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

  private async foto(page: Page): Promise<Buffer | null> {
    let foto: Buffer | null = null;
    for (let i = 0; i < 4 && !foto; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400));
      if (page.isClosed()) break;
      foto = await page.screenshot({ type: 'jpeg', quality: 60 }).catch(() => null);
    }
    return foto;
  }

  async ver(clave: string): Promise<PantallaAyuda> {
    const a = this.activas.get(clave);
    if (!this.pendientes.has(clave) && a && !a.page.isClosed()) {
      const tam = a.page.viewportSize() ?? { width: 1366, height: 768 };
      const foto = await this.foto(a.page);
      if (!foto) {
        throw new ErrorApp(409, 'PANTALLA_CARGANDO', 'La página está cargando. Espera un momento.');
      }
      return {
        imagen: `data:image/jpeg;base64,${foto.toString('base64')}`,
        ancho: tam.width,
        alto: tam.height,
        mensaje: a.paso,
        venceEn: null,
        esperando: false,
        controlPedido: a.control,
        ...(a.salida ? { salida: a.salida } : {}),
      };
    }
    const p = this.pendiente(clave);
    const tam = p.page.viewportSize() ?? { width: 1366, height: 768 };
    // Si la página está cambiando (tras un clic), se reintenta un momento.
    const foto = await this.foto(p.page);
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
      esperando: true,
      ...(a?.salida ? { salida: a.salida } : {}),
    };
  }

  /** Clic, texto, tecla o rueda sobre la página; «Listo» o «Cancelar» terminan la espera. */
  async gesto(clave: string, g: GestoAyuda): Promise<PantallaAyuda | null> {
    if (g.tipo === 'tomar') {
      const a = this.activas.get(clave);
      if (!this.pendientes.has(clave)) {
        if (!a) this.pendiente(clave);
        a!.control = true;
      }
      return this.ver(clave);
    }
    if (!this.pendientes.has(clave) && this.activas.has(clave)) {
      throw new ErrorApp(
        409,
        'SIN_CONTROL',
        'El robot está trabajando solo. Pulsa «Tomar el control» y espera a que se detenga.',
      );
    }
    const p = this.pendiente(clave);
    const tam = p.page.viewportSize() ?? { width: 1366, height: 768 };
    switch (g.tipo) {
      case 'listo':
        p.fin('listo');
        return null;
      case 'cancelar':
        p.fin('cancelado');
        return null;
      case 'clic': {
        const x = Math.min(Math.round(g.x * tam.width), tam.width - 1);
        const y = Math.min(Math.round(g.y * tam.height), tam.height - 1);
        const t = await textoPulsado(p.page, x, y);
        if (t) p.alPulsar?.(t);
        await p.page.mouse.click(x, y).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 500));
        break;
      }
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
