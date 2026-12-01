import { Inject, Injectable } from '@nestjs/common';
import type { PlataformaRobot, SalidaRobot } from '@nv/shared';
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright-core';
import { RobotProveedor } from '../codigos/robot-proveedor.js';
import { proxySpotify, zonaSpotify } from '../codigos/robot-spotify.js';
import type { AdaptadorPlataforma, DatosCuenta } from './adaptador.js';
import { AyudaEnVivo } from './ayuda-en-vivo.js';
import { AdaptadorDisney } from './disney.js';
import { ErrorCuenta, Navegante, type PedirAyuda } from './navegante.js';
import { AdaptadorPrime } from './prime.js';
import { avisoSinSalida, salidaDe } from './salida-robot.js';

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
  /** Lo que pulsaron personas otras veces, por paso (lo más usado primero). */
  aprendido?: Record<string, string[]>;
  /** Guarda lo que pulsó la persona cuando el robot no encontraba un paso. */
  alAprender?: (paso: string, texto: string) => Promise<void>;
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

  /** Dónde se pregunta la IP de salida (en las pruebas, un sitio falso). */
  urlIp = 'https://ipinfo.io/json';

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
    // El país de esta plataforma manda sobre el que traiga la dirección del proxy.
    const proxy = proxySpotify(p.entorno, undefined, true);
    try {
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
    let paginaViva: Page | null = null;
    try {
      const page = await ctx.newPage();
      paginaViva = page;
      this.ayuda.registrar(p.tareaId, page);
      const pedirAyuda: PedirAyuda = async (mensaje, resuelto, aprender) => {
        await p.alPedirAyuda(mensaje).catch(() => undefined);
        const pulsados: string[] = [];
        const fin = await this.ayuda.esperar(
          p.tareaId,
          page,
          mensaje,
          resuelto,
          undefined,
          aprender ? (t) => pulsados.push(t) : undefined,
        );
        await p.alSeguir().catch(() => undefined);
        // Lo último que pulsó es lo que llevó al paso (lo de antes suele ser abrir un menú).
        const ultimo = pulsados.at(-1);
        if (aprender && ultimo && (fin === 'listo' || fin === 'resuelto')) {
          await p.alAprender?.(aprender, ultimo).catch(() => undefined);
          const lista = (p.aprendido ??= {});
          lista[aprender] = [ultimo, ...(lista[aprender] ?? []).filter((x) => x !== ultimo)];
        }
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
      let buscando: string | undefined;
      navegante = new Navegante(page, pedirAyuda, {
        paso: (t) => {
          buscando = /^Buscando «(.+)»$/.exec(t)?.[1];
          this.ayuda.paso(p.tareaId, t);
        },
        antes: async () => {
          if (!this.ayuda.tomarControl(p.tareaId)) return;
          await pedirAyuda(
            buscando
              ? `Tienes el control. El robot iba a buscar «${buscando}»: si lo pulsas tú, lo recordará para la próxima. Pulsa «Listo, sigue» para devolvérselo.`
              : 'Tienes el control. Haz lo que haga falta en el cuadro y pulsa «Listo, sigue» para devolvérselo al robot.',
            undefined,
            buscando,
          );
        },
        aprendido: (paso) => p.aprendido?.[paso] ?? [],
      });
      navegante.salida = await this.salida(ctx, salidaDe(p.entorno), !!proxy);
      this.ayuda.salida(p.tareaId, `Sale con ${navegante.textoSalida()}`);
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
      if (paginaViva) this.ayuda.quitar(p.tareaId, paginaViva);
      await ctx.close().catch(() => undefined);
    }
  }

  /**
   * Pregunta con qué IP sale el navegador y lo muestra en la pantalla en vivo. Por proxy o
   * por tu internet, si no responde se detiene (no sigue con otra IP).
   */
  private async salida(
    ctx: BrowserContext,
    por: SalidaRobot,
    conProxy: boolean,
  ): Promise<{ ip: string | null; pais: string | null; por: SalidaRobot }> {
    // «proxy» sin proxy guardado sale por el servidor.
    const via: SalidaRobot = conProxy ? por : 'servidor';
    const r = await ctx.request.get(this.urlIp, { timeout: 30_000 }).catch(() => null);
    if (!r || !r.ok()) {
      if (via === 'servidor') return { ip: null, pais: null, por: via };
      throw new ErrorCuenta('NAVEGADOR', avisoSinSalida(via));
    }
    let datos: { ip?: unknown; country?: unknown } = {};
    try {
      datos = (await r.json()) as typeof datos;
    } catch {
      datos = {};
    }
    return {
      ip: typeof datos.ip === 'string' ? datos.ip.slice(0, 60) : null,
      pais: typeof datos.country === 'string' ? datos.country.slice(0, 2).toLowerCase() : null,
      por: via,
    };
  }
}
