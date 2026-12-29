/**
 * NV Robot: el programa que corre en una PC vinculada («Robot en tu PC»).
 *
 * Pregunta al panel si hay tareas de Disney+ o Prime Video, abre el Chrome de la PC
 * (con su internet, como una persona), hace la tarea con el mismo robot del servidor y
 * avisa cómo le fue. Si la plataforma pide un captcha o algo que el robot no sabe
 * resolver, se detiene: la persona lo resuelve en esa ventana de Chrome y pulsa ENTER.
 *
 * Nunca escribe en pantalla ni en archivos el correo, la clave, los códigos ni los PIN.
 * La sesión de cada cuenta vuelve al panel (cifrada allá); en la PC no queda nada.
 *
 * Uso: node nv-robot.mjs --vincular <llave> --servidor https://tu-dominio
 *      node nv-robot.mjs            (con la PC ya vinculada)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { FinTareaPc, PlataformaNvRobot, TareaPc } from '@nv/shared';
import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  chromium,
  type Page,
} from 'playwright-core';
import type { AdaptadorPlataforma, DatosCuenta } from '../adaptador.js';
import { AdaptadorDisney } from '../disney.js';
import { hacerTarea } from '../hacer-tarea.js';
import { nombreComparable } from '../leer-plataformas.js';
import { ErrorCuenta, Navegante, type PedirAyuda } from '../navegante.js';
import { AdaptadorPrime } from '../prime.js';
import { LLAVE_PC } from './protocolo.js';

const ARCHIVO = join(process.cwd(), 'nv-robot.json');
const ESPERA_SIN_TAREAS_MS = 10_000;
const ESPERA_AYUDA_MS = 10 * 60_000;
/** Lo más grande que acepta el panel para la sesión. */
const SESION_MAX = 850_000;

// El servidor solo le da a NV Robot tareas de Disney+ y Prime Video.
const ADAPTADORES: Record<PlataformaNvRobot, AdaptadorPlataforma> = {
  disney: new AdaptadorDisney(),
  prime: new AdaptadorPrime(),
};
const NOMBRE_TAREA: Record<TareaPc['tipo'], string> = {
  revisar: 'Revisar',
  cambiar_clave: 'Cambiar contraseña',
  cerrar_sesiones: 'Sacar todos los dispositivos',
  crear_perfil: 'Crear perfil',
  editar_perfil: 'Cambiar nombre de perfil',
  borrar_perfil: 'Borrar perfil',
  poner_pin: 'Poner o cambiar PIN',
  recuperar_clave: 'Recuperar contraseña',
  enviar_codigo: 'Enviar código de inicio',
  quitar_pin: 'Quitar PIN',
  cortar_cliente: 'Cortar cliente',
  cerrar_dispositivos: 'Cerrar dispositivos',
  activar_tv: 'Código QR (TV)',
  unir_plan: 'Unir al plan',
  flujo: 'Flujo grabado',
};

interface Config {
  servidor: string;
  llave: string;
}

const hora = () => new Date().toLocaleTimeString('es-VE', { hour12: false });
const decir = (t: string) => console.log(`[${hora()}] ${t}`);
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

function argumento(nombre: string): string | undefined {
  const i = process.argv.indexOf(nombre);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function leerConfig(): Config | null {
  const llave = argumento('--vincular');
  const servidor = argumento('--servidor');
  if (llave && servidor) {
    const c = { servidor: servidor.replace(/\/+$/, ''), llave: llave.trim() };
    writeFileSync(ARCHIVO, JSON.stringify(c, null, 2), { mode: 0o600 });
    return c;
  }
  if (!existsSync(ARCHIVO)) return null;
  try {
    const c = JSON.parse(readFileSync(ARCHIVO, 'utf8')) as Config;
    return c.servidor && c.llave ? c : null;
  } catch {
    return null;
  }
}

/** Habla con el panel. Lanza Error con un texto que se puede mostrar. */
class Panel {
  constructor(private readonly c: Config) {}

  async pedir<T>(metodo: 'GET' | 'POST', ruta: string, cuerpo?: unknown): Promise<T> {
    let r: Response;
    try {
      r = await fetch(`${this.c.servidor}/api/v1/robot-pc${ruta}`, {
        method: metodo,
        headers: {
          [LLAVE_PC]: this.c.llave,
          ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
        signal: AbortSignal.timeout(90_000),
      });
    } catch {
      throw new Error('No hay conexión con el panel. Revisa tu internet.');
    }
    if (r.status === 401) {
      throw new ErrorVinculo('Esta PC ya no está vinculada. Vincúlala de nuevo desde el panel.');
    }
    if (!r.ok) throw new Error(`El panel respondió ${r.status}.`);
    return (await r.json()) as T;
  }
}

class ErrorVinculo extends Error {}

/** Espera ENTER en esta ventana (o que se resuelva solo, se cancele o se acabe el tiempo). */
function esperarEnter(): { promesa: Promise<void>; cerrar: () => void } {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const promesa = new Promise<void>((r) => rl.once('line', () => r()));
  return { promesa, cerrar: () => rl.close() };
}

/** Texto del botón o enlace que pulsó la persona (para que el robot lo aprenda). */
function escucharClics(ctx: BrowserContext, alPulsar: (texto: string) => void) {
  return ctx
    .exposeBinding('__nvPulso', (_f, texto: unknown) => {
      if (typeof texto === 'string' && texto.trim()) alPulsar(texto.trim().slice(0, 80));
    })
    .then(() =>
      ctx.addInitScript(`document.addEventListener('click', (e) => {
        const el = e.target && e.target.closest
          ? e.target.closest('a, button, [role="button"], [role="link"], [role="menuitem"], label')
          : null;
        const t = ((el && (el.innerText || el.getAttribute('aria-label'))) || '').split('\\n')[0];
        if (window.__nvPulso) window.__nvPulso(t);
      }, true);`),
    );
}

async function abrirNavegador(): Promise<Browser> {
  const opciones = {
    headless: false,
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--disable-blink-features=AutomationControlled', '--start-maximized'],
  };
  // Chrome instalado en otra carpeta: NV_ROBOT_NAVEGADOR=C:\\ruta\\chrome.exe
  const ruta = process.env['NV_ROBOT_NAVEGADOR']?.trim();
  if (ruta) return chromium.launch({ ...opciones, executablePath: ruta });
  try {
    return await chromium.launch({ ...opciones, channel: 'chrome' });
  } catch {
    // Sin Google Chrome, Edge (viene con Windows).
    return chromium.launch({ ...opciones, channel: 'msedge' }).catch(() => {
      throw new ErrorCuenta(
        'NAVEGADOR',
        'No se pudo abrir Chrome ni Edge en la PC. Instala Google Chrome.',
      );
    });
  }
}

/** Sesión para guardar en el panel (si es muy grande, solo las cookies). */
function sesionParaGuardar(estado: Awaited<ReturnType<BrowserContext['storageState']>>) {
  const toda = JSON.stringify(estado);
  if (toda.length <= SESION_MAX) return toda;
  const cookies = JSON.stringify({ cookies: estado.cookies, origins: [] });
  return cookies.length <= SESION_MAX ? cookies : JSON.stringify({ cookies: [], origins: [] });
}

async function hacer(panel: Panel, t: TareaPc): Promise<FinTareaPc> {
  const adaptador = ADAPTADORES[t.plataforma as PlataformaNvRobot];
  let cancelada = false;
  const vigilar = setInterval(() => {
    panel
      .pedir<{ sigue: boolean }>('GET', `/tareas/${t.id}/estado`)
      .then((r) => {
        if (!r.sigue) cancelada = true;
      })
      .catch(() => undefined);
  }, 5_000);
  let navegador: Browser | null = null;
  let navegante: Navegante | null = null;
  try {
    navegador = await abrirNavegador();
    let estado: BrowserContextOptions['storageState'];
    try {
      estado = t.sesion ? JSON.parse(t.sesion) : undefined;
    } catch {
      estado = undefined;
    }
    const ctx = await navegador.newContext({
      storageState: estado,
      viewport: null,
      locale: 'es-419',
      extraHTTPHeaders: { 'Accept-Language': 'es-419,es;q=0.9,en;q=0.6' },
    });
    ctx.setDefaultTimeout(20_000);
    let escuchando = false;
    let pulsados: string[] = [];
    await escucharClics(ctx, (texto) => {
      if (escuchando) pulsados.push(texto);
    }).catch(() => undefined);
    const page: Page = await ctx.newPage();
    await page.bringToFront().catch(() => undefined);

    const pedirAyuda: PedirAyuda = async (mensaje, resuelto, aprender) => {
      await panel.pedir('POST', `/tareas/${t.id}/ayuda`, { mensaje }).catch(() => undefined);
      console.log('');
      decir(`⚠  EL ROBOT NECESITA AYUDA: ${mensaje}`);
      decir('   Hazlo en la ventana de Chrome que abrió el robot y luego pulsa ENTER aquí.');
      await page.bringToFront().catch(() => undefined);
      pulsados = [];
      escuchando = true;
      const enter = esperarEnter();
      const limite = Date.now() + ESPERA_AYUDA_MS;
      let fin: 'listo' | 'cancelado' | 'tiempo' | null = null;
      void enter.promesa.then(() => {
        fin ??= 'listo';
      });
      while (!fin) {
        await dormir(1_500);
        if (cancelada) fin = 'cancelado';
        else if (Date.now() > limite) fin = 'tiempo';
        else if (resuelto && (await resuelto().catch(() => false))) fin = 'listo';
      }
      enter.cerrar();
      escuchando = false;
      await panel.pedir('POST', `/tareas/${t.id}/seguir`).catch(() => undefined);
      if (fin === 'cancelado') throw new ErrorCuenta('CANCELADA', 'Se canceló desde el panel.');
      if (fin === 'tiempo') {
        throw new ErrorCuenta(
          'SIN_AYUDA',
          `Nadie respondió en 10 minutos. El robot pedía: ${mensaje}`.slice(0, 300),
        );
      }
      decir('   Gracias, el robot sigue.');
      const ultimo = pulsados.at(-1);
      if (aprender && ultimo) {
        await panel
          .pedir('POST', `/tareas/${t.id}/aprender`, { paso: aprender.slice(0, 80), texto: ultimo })
          .catch(() => undefined);
        const lista = (t.aprendido[aprender] ??= []);
        t.aprendido[aprender] = [ultimo, ...lista.filter((x) => x !== ultimo)];
      }
    };

    navegante = new Navegante(page, pedirAyuda, {
      paso: (texto) => decir(`   ${texto}`),
      antes: async () => {
        if (cancelada) throw new ErrorCuenta('CANCELADA', 'Se canceló desde el panel.');
      },
      aprendido: (paso) => t.aprendido[paso] ?? [],
    });
    navegante.salida = { ip: null, pais: null, por: 'casa' };

    const d: DatosCuenta = {
      correo: t.correo,
      clave: t.clave,
      pedirCodigo: async (desde) =>
        (
          await panel
            .pedir<{ codigo: string | null }>('POST', `/tareas/${t.id}/codigo`, {
              desde: desde.toISOString(),
            })
            .catch(() => ({ codigo: null }))
        ).codigo,
      pinDe: async (nombre) =>
        t.pines.find((p) => nombreComparable(p.nombre) === nombreComparable(nombre))?.pin ?? null,
    };

    await adaptador.entrar(navegante, d);
    const r = await hacerTarea(t.tipo, adaptador, navegante, d, t.datos);
    const sesion = sesionParaGuardar(await ctx.storageState());
    return {
      resultado: {
        lectura: r.lectura,
        perfiles: r.perfiles,
        mensaje: r.mensaje,
        diagnostico: r.diagnostico ?? null,
        // La clave, el PIN y el nombre los pone el panel con lo que pidió el equipo.
      },
      sesion,
    };
  } catch (err) {
    const e =
      err instanceof ErrorCuenta
        ? err
        : new ErrorCuenta('NO_SE_PUDO', `${adaptador.nombre} tardó demasiado o cambió su página.`);
    const diagnostico =
      e.diagnostico ?? (navegante ? await navegante.diagnostico('error').catch(() => null) : null);
    return { error: { motivo: e.motivo, mensaje: e.message.slice(0, 300), diagnostico } };
  } finally {
    clearInterval(vigilar);
    await navegador?.close().catch(() => undefined);
  }
}

async function main() {
  console.log('NV Robot · Robot en tu PC (Disney+ y Prime Video)');
  const config = leerConfig();
  if (!config) {
    console.log(
      'Esta PC no está vinculada. En el panel, Gestión automática → «Robot en tu PC» → «Vincular esta PC», y corre el comando que te da.',
    );
    process.exitCode = 1;
    return;
  }
  const panel = new Panel(config);
  try {
    const yo = await panel.pedir<{ nombre: string }>('GET', '/yo');
    decir(`Conectado como «${yo.nombre}». Deja esta ventana abierta; ciérrala para detenerlo.`);
  } catch (err) {
    decir((err as Error).message);
    process.exitCode = 1;
    return;
  }
  let anterior: string | null = null;
  let avisoEspera = false;
  for (;;) {
    let tarea: TareaPc | null = null;
    try {
      tarea = (await panel.pedir<{ tarea: TareaPc | null }>('POST', '/tomar')).tarea;
    } catch (err) {
      decir((err as Error).message);
      if (err instanceof ErrorVinculo) {
        process.exitCode = 1;
        return;
      }
      await dormir(30_000);
      continue;
    }
    if (!tarea) {
      if (!avisoEspera) decir('Esperando tareas…');
      avisoEspera = true;
      await dormir(ESPERA_SIN_TAREAS_MS);
      continue;
    }
    avisoEspera = false;
    // Entre cuentas distintas, una pausa al azar (como una persona).
    if (anterior && anterior !== tarea.correo) {
      const ms = Math.round(30_000 + Math.random() * 40_000);
      decir(`Pausa de ${Math.round(ms / 1000)} s antes de la siguiente cuenta.`);
      await dormir(ms);
    }
    anterior = tarea.correo;
    const nombre = ADAPTADORES[tarea.plataforma as PlataformaNvRobot].nombre;
    decir(`Tarea: ${NOMBRE_TAREA[tarea.tipo]} en ${nombre}.`);
    const fin = await hacer(panel, tarea);
    decir('error' in fin ? `✗ ${fin.error.mensaje}` : `✓ ${fin.resultado.mensaje ?? 'Listo.'}`);
    try {
      const r = await panel.pedir<{ ok: boolean }>('POST', `/tareas/${tarea.id}/fin`, fin);
      if (!r.ok) decir('   El panel ya no esperaba esta tarea (¿la cancelaron?).');
    } catch (err) {
      decir(`   No se pudo avisar al panel: ${(err as Error).message}`);
    }
    // Lo que se recibió (clave, PIN) no se guarda en la PC.
    tarea = null;
  }
}

void main();
