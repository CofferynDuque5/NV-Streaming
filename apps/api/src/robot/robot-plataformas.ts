import { Inject, Injectable } from '@nestjs/common';
import type { PlataformaRobot } from '@nv/shared';
import type { Browser, BrowserContext, BrowserContextOptions } from 'playwright-core';
import { RobotProveedor } from '../codigos/robot-proveedor.js';
import { proxySpotify, zonaSpotify } from '../codigos/robot-spotify.js';
import type { AdaptadorPlataforma, DatosCuenta } from './adaptador.js';
import { AyudaEnVivo } from './ayuda-en-vivo.js';
import { AdaptadorDisney } from './disney.js';
import { ErrorCuenta, Navegante, type PedirAyuda } from './navegante.js';
import { AdaptadorPrime } from './prime.js';

export interface PedidoTrabajo {
  tareaId: string;
  plataforma: PlataformaRobot;
  /** Cookies guardadas (JSON de Playwright), o null para entrar de cero. */
  sesion: string | null;
  /** SPOTIFY_PROXY y SPOTIFY_PROXY_PAIS (el proxy es el mismo del robot de Spotify). */
  entorno: NodeJS.ProcessEnv;
  datos: DatosCuenta;
  /** Avisa que el robot quedó esperando a una persona (o que siguió). */
  alPedirAyuda: (mensaje: string) => Promise<void>;
  alSeguir: () => Promise<void>;
}

/** User-Agent de Chrome en Linux con la versión real del navegador del servidor. */
function agenteDe(navegador: Browser): string {
  const mayor = /^(\d+)/.exec(navegador.version())?.[1] ?? '140';
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${mayor}.0.0.0 Safari/537.36`;
}

/**
 * Abre el navegador del servidor con el proxy, la sesión guardada de la cuenta y la
 * ayuda en vivo, y le pasa al trabajo la página y el adaptador de la plataforma.
 * Usa el navegador sin hacer fila (puede quedarse esperando a una persona sin trancar
 * los códigos del proveedor); los trabajos de este robot van uno a la vez igual.
 */
@Injectable()
export class RobotPlataformas {
  /** Adaptadores por plataforma (en las pruebas, apuntan a un sitio falso). */
  adaptadores: Record<PlataformaRobot, AdaptadorPlataforma> = {
    disney: new AdaptadorDisney(),
    prime: new AdaptadorPrime(),
  };

  constructor(
    @Inject(RobotProveedor) private readonly base: RobotProveedor,
    @Inject(AyudaEnVivo) private readonly ayuda: AyudaEnVivo,
  ) {}

  trabajar<T>(
    p: PedidoTrabajo,
    fn: (a: AdaptadorPlataforma, n: Navegante) => Promise<T>,
  ): Promise<{ resultado: T; sesion: string }> {
    return this.base.usarNavegadorAparte((navegador) => this.con(navegador, p, fn));
  }

  private async con<T>(
    navegador: Browser,
    p: PedidoTrabajo,
    fn: (a: AdaptadorPlataforma, n: Navegante) => Promise<T>,
  ): Promise<{ resultado: T; sesion: string }> {
    let estado: BrowserContextOptions['storageState'];
    try {
      estado = p.sesion ? JSON.parse(p.sesion) : undefined;
    } catch {
      estado = undefined;
    }
    let ctx: BrowserContext;
    try {
      const proxy = proxySpotify(p.entorno);
      ctx = await navegador.newContext({
        ...(proxy ? { proxy } : {}),
        storageState: estado,
        locale: 'es-419',
        timezoneId: zonaSpotify(p.entorno),
        viewport: { width: 1280, height: 800 },
        extraHTTPHeaders: { 'Accept-Language': 'es-419,es;q=0.9,en;q=0.6' },
        userAgent: agenteDe(navegador),
      });
      await ctx.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => undefined });
      });
    } catch {
      throw new ErrorCuenta('NAVEGADOR', 'No se pudo abrir el navegador del servidor.');
    }
    ctx.setDefaultTimeout(20_000);
    const adaptador = this.adaptadores[p.plataforma];
    let navegante: Navegante | null = null;
    try {
      const page = await ctx.newPage();
      const pedirAyuda: PedirAyuda = async (mensaje, resuelto) => {
        await p.alPedirAyuda(mensaje).catch(() => undefined);
        const fin = await this.ayuda.esperar(p.tareaId, page, mensaje, resuelto);
        await p.alSeguir().catch(() => undefined);
        if (fin === 'cancelado') {
          throw new ErrorCuenta('CANCELADA', 'Se canceló desde el panel.');
        }
        if (fin === 'tiempo') {
          throw new ErrorCuenta(
            'SIN_AYUDA',
            `Nadie respondió en 5 minutos. El robot pedía: ${mensaje}`.slice(0, 300),
          );
        }
      };
      navegante = new Navegante(page, pedirAyuda);
      await adaptador.entrar(navegante, p.datos);
      const resultado = await fn(adaptador, navegante);
      return { resultado, sesion: JSON.stringify(await ctx.storageState()) };
    } catch (err) {
      if (err instanceof ErrorCuenta) {
        if (err.diagnostico || !navegante) throw err;
        throw new ErrorCuenta(
          err.motivo,
          err.message,
          await navegante.diagnostico('error').catch(() => null),
        );
      }
      throw new ErrorCuenta(
        'NO_SE_PUDO',
        `${adaptador.nombre} tardó demasiado o cambió su página.`,
        navegante ? await navegante.diagnostico('error').catch(() => null) : null,
      );
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }
}
