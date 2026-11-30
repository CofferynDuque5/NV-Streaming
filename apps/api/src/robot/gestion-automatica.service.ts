import { randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Prisma, PrismaClient, TareaRobot } from '@nv/db';
import {
  type CuentaRobotPublica,
  type DiagnosticoRobot,
  type EstadoTareaRobot,
  type GestoAyuda,
  type LecturaPlataforma,
  type ListaRobotPublica,
  NOMBRE_PLATAFORMA_ROBOT,
  type PantallaAyuda,
  type PedirTareaRobotEntrada,
  type PerfilWeb,
  type PlataformaRobot,
  type PruebaProxySpotify,
  type RevisarPlataformaEntrada,
  type SalidaRobot,
  type TareaRobotPublica,
  type TipoTareaRobot,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { contextoClaveBuzon, contextoUsuarioBuzon } from '../codigos/codigos.service.js';
import { ConectorCodigosService } from '../codigos/conector.service.js';
import { textoDeHtml } from '../codigos/extraer.js';
import { LectorImap } from '../codigos/lector-imap.js';
import { ErrorSpotify, RobotSpotify } from '../codigos/robot-spotify.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { encolarAvisoDatos } from '../cuentas/aviso-datos.js';
import { contextoClave, contextoPin, contextoUsuario, dia } from '../cuentas/cuentas.service.js';
import type { AdaptadorPlataforma, DatosCuenta } from './adaptador.js';
import { AyudaEnVivo } from './ayuda-en-vivo.js';
import {
  claveNueva,
  codigoDelCorreo,
  compararPerfiles,
  esCorreoCodigo,
  fechaAplicable,
  leerCuenta,
  nombreComparable,
} from './leer-plataformas.js';
import { ErrorCuenta, type Navegante } from './navegante.js';
import { RobotPlataformas } from './robot-plataformas.js';
import { comandoTunel, conSalida, esSalida } from './salida-robot.js';

const ctxDatos = (tareaId: string) => `robot:${tareaId}:datos`;
const ctxSesion = (cuentaId: string) => `robot:${cuentaId}:sesion`;
/** El proxy es el mismo que se guarda en Revisión de Spotify. */
const CTX_PROXY_SPOTIFY = 'spotify:proxy';
const PENDIENTES: EstadoTareaRobot[] = ['en_cola', 'trabajando', 'esperando_ayuda'];
/** Cuántas tareas se muestran por cuenta. */
const TAREAS_POR_CUENTA = 8;

/** Qué servicios cuentan como cada plataforma (por el nombre del servicio). */
export function filtroServicio(plataforma: PlataformaRobot): Prisma.ServicioWhereInput {
  return plataforma === 'disney'
    ? { nombre: { contains: 'disney', mode: 'insensitive' } }
    : {
        OR: [
          { nombre: { contains: 'prime', mode: 'insensitive' } },
          { nombre: { contains: 'amazon', mode: 'insensitive' } },
        ],
      };
}

interface DatosTarea {
  clave?: string;
  pin?: string;
  nombre?: string;
  nombreWeb?: string;
}

function detalleDe(e: PedirTareaRobotEntrada): string | null {
  switch (e.tipo) {
    case 'crear_perfil':
      return e.nombre;
    case 'editar_perfil':
      return `${e.nombreWeb} → ${e.nombre}`;
    case 'borrar_perfil':
    case 'poner_pin':
    case 'quitar_pin':
      return e.nombreWeb;
    default:
      return null;
  }
}

/** ¿Está ese perfil en la lista de la web? */
const tienePerfil = (lista: PerfilWeb[], nombre: string) =>
  lista.some((p) => nombreComparable(p.nombre) === nombreComparable(nombre));

/**
 * Gestión automática de Disney+ y Prime Video: el robot revisa las cuentas y hace los
 * cambios que pide el equipo, uno a la vez y solo cuando alguien lo pide.
 * Al revisar, si la cuenta está al día, actualiza la fecha de vencimiento en la web
 * (solo ese dato). Con pago fallido, pausa o caída no cambia nada: solo avisa.
 * Un cambio (clave, PIN, nombre de perfil) se guarda en el panel solo si el robot
 * confirma que se hizo en la plataforma, y se avisa a los clientes que lo usan.
 */
@Injectable()
export class GestionAutomaticaService implements OnModuleInit {
  private readonly log = new Logger('GestionAutomatica');
  private corriendo = false;
  /** Última vez que se le pidió un código al proveedor por cada cuenta. */
  private readonly consultasProveedor = new Map<string, number>();
  /** Pausa al azar entre cuentas distintas (ms), para no parecer un robot. */
  pausaEntreCuentas: [number, number] = [30_000, 70_000];

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(LectorImap) private readonly lector: LectorImap,
    @Inject(ConectorCodigosService) private readonly conector: ConectorCodigosService,
    @Inject(RobotPlataformas) private readonly robot: RobotPlataformas,
    @Inject(AyudaEnVivo) private readonly ayuda: AyudaEnVivo,
    @Inject(RobotSpotify) private readonly robotSpotify: RobotSpotify,
  ) {}

  /** Si el servidor se reinició a mitad de un trabajo, esas tareas quedan con aviso. */
  async onModuleInit() {
    await this.prisma.tareaRobot
      .updateMany({
        where: { estado: { in: PENDIENTES } },
        data: {
          estado: 'error',
          mensaje: 'Se reinició el servidor antes de terminar. Vuelve a pedirlo.',
          terminadaEn: new Date(),
        },
      })
      .catch(() => undefined);
  }

  // ── Configuración ──────────────────────────────────────────────────────────

  /** Proxy (el de Spotify) y el país de esta plataforma. Nunca sale la clave del proxy. */
  private async entorno(plataforma: PlataformaRobot): Promise<NodeJS.ProcessEnv> {
    const [c, conf] = await Promise.all([
      this.prisma.configSpotify.findUnique({ where: { id: 1 } }),
      this.prisma.configRobot.findUnique({ where: { plataforma } }),
    ]);
    let proxy = process.env['SPOTIFY_PROXY'] ?? '';
    if (c) {
      try {
        proxy = this.cifrador.descifrar(c.proxyCifrado, CTX_PROXY_SPOTIFY);
      } catch {
        proxy = process.env['SPOTIFY_PROXY'] ?? '';
      }
    }
    return conSalida(
      { SPOTIFY_PROXY: proxy, SPOTIFY_PROXY_PAIS: conf?.pais ?? '' },
      esSalida(conf?.salida),
    );
  }

  /** Por dónde sale el robot en esta plataforma: proxy, tu internet o el servidor. */
  async guardarSalida(
    auth: ContextoAuth,
    plataforma: PlataformaRobot,
    salida: SalidaRobot,
    cliente: InfoCliente,
  ) {
    await this.prisma.configRobot.upsert({
      where: { plataforma },
      create: { plataforma, salida, actualizadoPorId: auth.usuario.id },
      update: { salida, actualizadoPorId: auth.usuario.id },
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.salida_guardada',
      entidad: 'config_robot',
      entidadId: plataforma,
      despues: { salida },
      cliente,
    });
    return this.listar(plataforma);
  }

  /** Sale como saldría el robot y dice con qué IP y país se ve, sin entrar a la plataforma. */
  async probarSalida(plataforma: PlataformaRobot): Promise<PruebaProxySpotify> {
    try {
      const r = await this.robotSpotify.probarProxy(await this.entorno(plataforma), true);
      return { ok: true, ip: r.ip, pais: r.pais, error: null };
    } catch (err) {
      const mensaje = err instanceof ErrorSpotify ? err.message : 'No se pudo salir a internet.';
      return { ok: false, ip: null, pais: null, error: mensaje };
    }
  }

  async guardarPais(
    auth: ContextoAuth,
    plataforma: PlataformaRobot,
    pais: string,
    cliente: InfoCliente,
  ) {
    const valor = pais || null;
    await this.prisma.configRobot.upsert({
      where: { plataforma },
      create: { plataforma, pais: valor, actualizadoPorId: auth.usuario.id },
      update: { pais: valor, actualizadoPorId: auth.usuario.id },
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.pais_guardado',
      entidad: 'config_robot',
      entidadId: plataforma,
      despues: { pais: valor },
      cliente,
    });
    return this.listar(plataforma);
  }

  // ── Lista ──────────────────────────────────────────────────────────────────

  private publicaTarea(t: TareaRobot): TareaRobotPublica {
    return {
      id: t.id,
      tipo: t.tipo as TipoTareaRobot,
      estado: t.estado as EstadoTareaRobot,
      detalle: t.detalle,
      mensaje: t.estado === 'esperando_ayuda' ? (this.ayuda.mensaje(t.id) ?? t.mensaje) : t.mensaje,
      lectura: (t.lectura as LecturaPlataforma | null) ?? null,
      fechaAplicada: t.fechaAplicada,
      fechaAnterior: dia(t.fechaAnterior),
      diagnostico: (t.diagnostico as DiagnosticoRobot | null) ?? null,
      creadaEn: iso(t.creadoEn)!,
      terminadaEn: iso(t.terminadaEn),
    };
  }

  async listar(plataforma: PlataformaRobot): Promise<ListaRobotPublica> {
    const [filas, conf, proxy] = await Promise.all([
      this.prisma.cuentaServicio.findMany({
        where: { servicio: filtroServicio(plataforma), estado: { not: 'retirada' } },
        select: {
          id: true,
          pista: true,
          estado: true,
          facturaEn: true,
          servicio: { select: { nombre: true } },
          sesionRobot: { select: { cuentaId: true } },
          perfiles: {
            select: { id: true, numero: true, nombre: true, pinCifrado: true, estado: true },
            orderBy: { numero: 'asc' },
          },
          tareasRobot: { orderBy: { creadoEn: 'desc' }, take: TAREAS_POR_CUENTA },
        },
        orderBy: [{ facturaEn: { sort: 'asc', nulls: 'last' } }, { creadoEn: 'asc' }],
      }),
      this.prisma.configRobot.findUnique({ where: { plataforma } }),
      this.prisma.configSpotify.findUnique({ where: { id: 1 }, select: { id: true } }),
    ]);
    // La última revisión que salió bien puede no estar entre las últimas tareas.
    const ids = filas.map((f) => f.id);
    const revisiones = ids.length
      ? await this.prisma.tareaRobot.findMany({
          where: { cuentaId: { in: ids }, tipo: 'revisar', estado: 'lista' },
          orderBy: { creadoEn: 'desc' },
          distinct: ['cuentaId'],
        })
      : [];
    const ultima = new Map(revisiones.map((r) => [r.cuentaId, r]));
    const cuentas: CuentaRobotPublica[] = filas.map((f) => {
      const perfilesPanel = f.perfiles.map((p) => ({
        perfilId: p.id,
        numero: p.numero,
        nombre: p.nombre,
        conPin: !!p.pinCifrado,
        estado: p.estado,
      }));
      const r = ultima.get(f.id) ?? null;
      const lectura = (r?.lectura as LecturaPlataforma | null) ?? null;
      return {
        cuentaId: f.id,
        pista: f.pista,
        servicio: f.servicio.nombre,
        estadoCuenta: f.estado,
        facturaEn: dia(f.facturaEn),
        conSesion: !!f.sesionRobot,
        perfilesPanel,
        ultimaRevision: r ? this.publicaTarea(r) : null,
        comparacion: lectura?.perfiles ? compararPerfiles(perfilesPanel, lectura.perfiles) : null,
        tareas: f.tareasRobot.map((t) => this.publicaTarea(t)),
      };
    });
    return {
      plataforma,
      pais: conf?.pais ?? null,
      salida: esSalida(conf?.salida),
      comandoTunel: comandoTunel(),
      conProxy: !!proxy || !!process.env['SPOTIFY_PROXY']?.trim(),
      corriendo: this.corriendo,
      cuentas,
      aprendizajes: (
        await this.prisma.aprendizajeRobot.findMany({
          where: { plataforma },
          orderBy: [{ paso: 'asc' }, { veces: 'desc' }],
          take: 200,
        })
      ).map((a) => ({
        id: a.id,
        paso: a.paso,
        texto: a.texto,
        veces: a.veces,
        actualizadoEn: a.actualizadoEn.toISOString(),
      })),
    };
  }

  // ── Lo aprendido ───────────────────────────────────────────────────────────

  /** Lo aprendido por paso, lo más usado (y reciente) primero. */
  private async aprendido(plataforma: PlataformaRobot): Promise<Record<string, string[]>> {
    const filas = await this.prisma.aprendizajeRobot.findMany({
      where: { plataforma },
      orderBy: [{ veces: 'desc' }, { actualizadoEn: 'desc' }],
    });
    const r: Record<string, string[]> = {};
    for (const f of filas) (r[f.paso] ??= []).push(f.texto);
    return r;
  }

  private async aprender(plataforma: PlataformaRobot, paso: string, texto: string) {
    const p = paso.slice(0, 80);
    const t = texto.slice(0, 80);
    await this.prisma.aprendizajeRobot.upsert({
      where: { plataforma_paso_texto: { plataforma, paso: p, texto: t } },
      create: { plataforma, paso: p, texto: t },
      update: { veces: { increment: 1 } },
    });
  }

  /** Olvida algo que el robot aprendió mal (lo pide una persona desde el panel). */
  async olvidar(auth: ContextoAuth, plataforma: PlataformaRobot, id: string, cliente: InfoCliente) {
    const a = await this.prisma.aprendizajeRobot.findFirst({ where: { id, plataforma } });
    if (!a) throw Errores.noEncontrado('Lo aprendido');
    await this.prisma.aprendizajeRobot.delete({ where: { id: a.id } });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.aprendizaje_olvidado',
      entidad: 'aprendizaje_robot',
      entidadId: a.id,
      antes: { paso: a.paso, texto: a.texto, veces: a.veces },
      cliente,
    });
    return this.listar(plataforma);
  }

  // ── Pedir trabajos ─────────────────────────────────────────────────────────

  private async cuentaDe(plataforma: PlataformaRobot, cuentaId: string) {
    const c = await this.prisma.cuentaServicio.findFirst({
      where: { id: cuentaId, servicio: filtroServicio(plataforma), estado: { not: 'retirada' } },
      select: { id: true },
    });
    if (!c) {
      throw new ErrorApp(
        404,
        'CUENTA_NO_ENCONTRADA',
        `Esa cuenta no es de ${NOMBRE_PLATAFORMA_ROBOT[plataforma]}.`,
      );
    }
    return c;
  }

  /** Revisa ahora las cuentas pedidas (o todas las de la plataforma), una a la vez. */
  async revisar(
    auth: ContextoAuth,
    plataforma: PlataformaRobot,
    e: RevisarPlataformaEntrada,
    cliente: InfoCliente,
  ) {
    const todas = await this.prisma.cuentaServicio.findMany({
      where: {
        servicio: filtroServicio(plataforma),
        estado: { not: 'retirada' },
        ...(e.cuentaIds?.length ? { id: { in: e.cuentaIds } } : {}),
      },
      select: {
        id: true,
        tareasRobot: {
          where: { tipo: 'revisar', estado: { in: PENDIENTES } },
          select: { id: true },
        },
      },
    });
    const nuevas = todas.filter((c) => c.tareasRobot.length === 0);
    if (nuevas.length) {
      await this.prisma.tareaRobot.createMany({
        data: nuevas.map((c) => ({
          cuentaId: c.id,
          plataforma,
          tipo: 'revisar',
          pedidaPorId: auth.usuario.id,
        })),
      });
      await this.auditoria.registrar({
        actorId: auth.usuario.id,
        accion: 'robot.revision_pedida',
        entidad: 'cuenta_servicio',
        despues: { plataforma, cuentas: nuevas.length },
        cliente,
      });
      void this.procesar();
    }
    return this.listar(plataforma);
  }

  /** Un cambio en una cuenta: contraseña, dispositivos, perfiles o PIN. */
  async pedir(
    auth: ContextoAuth,
    plataforma: PlataformaRobot,
    cuentaId: string,
    e: PedirTareaRobotEntrada,
    cliente: InfoCliente,
  ) {
    await this.cuentaDe(plataforma, cuentaId);
    const perfilId = 'perfilId' in e && e.perfilId ? e.perfilId : null;
    if (perfilId) {
      const p = await this.prisma.perfilCuenta.findFirst({
        where: { id: perfilId, cuentaId },
        select: { id: true },
      });
      if (!p) throw Errores.noEncontrado('El perfil');
    }
    const pendientes = await this.prisma.tareaRobot.count({
      where: { cuentaId, estado: { in: PENDIENTES } },
    });
    if (pendientes >= 10) {
      throw new ErrorApp(
        409,
        'DEMASIADAS_TAREAS',
        'Esa cuenta ya tiene 10 trabajos en espera. Espera a que terminen.',
      );
    }
    const datos: DatosTarea = {};
    if (e.tipo === 'cambiar_clave') datos.clave = e.clave ?? claveNueva((n) => randomInt(n));
    if (e.tipo === 'poner_pin') datos.pin = e.pin;
    if ('nombre' in e) datos.nombre = e.nombre;
    if ('nombreWeb' in e) datos.nombreWeb = e.nombreWeb;
    // La tarea nace con sus datos cifrados: si la cola ya está corriendo, no la toma a medias.
    const id = randomUUID();
    await this.prisma.tareaRobot.create({
      data: {
        id,
        cuentaId,
        plataforma,
        tipo: e.tipo,
        detalle: detalleDe(e),
        perfilId,
        pedidaPorId: auth.usuario.id,
        datosCifrados: Object.keys(datos).length
          ? this.cifrador.cifrar(JSON.stringify(datos), ctxDatos(id))
          : null,
      },
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.tarea_pedida',
      entidad: 'cuenta_servicio',
      entidadId: cuentaId,
      // Nunca la clave ni el PIN.
      despues: {
        plataforma,
        tipo: e.tipo,
        perfilId,
        claveInventada: e.tipo === 'cambiar_clave' && !e.clave,
      },
      cliente,
    });
    void this.procesar();
    return this.listar(plataforma);
  }

  /** Cancela una tarea en espera, o la que está esperando ayuda. */
  async cancelar(auth: ContextoAuth, tareaId: string, cliente: InfoCliente) {
    const t = await this.prisma.tareaRobot.findUnique({ where: { id: tareaId } });
    if (!t) throw Errores.noEncontrado('La tarea');
    if (t.estado === 'en_cola') {
      await this.prisma.tareaRobot.update({
        where: { id: t.id },
        data: {
          estado: 'cancelada',
          mensaje: 'Cancelada antes de empezar.',
          terminadaEn: new Date(),
        },
      });
    } else if (this.ayuda.hay(t.id)) {
      await this.ayuda.gesto(t.id, { tipo: 'cancelar' });
    } else if (PENDIENTES.includes(t.estado as EstadoTareaRobot)) {
      throw new ErrorApp(
        409,
        'TAREA_TRABAJANDO',
        'El robot está trabajando en esa tarea. Podrás cancelarla si pide ayuda.',
      );
    } else {
      return this.listar(t.plataforma as PlataformaRobot);
    }
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.tarea_cancelada',
      entidad: 'tarea_robot',
      entidadId: t.id,
      cliente,
    });
    return this.listar(t.plataforma as PlataformaRobot);
  }

  // ── Ayuda en vivo ──────────────────────────────────────────────────────────

  pantalla(tareaId: string): Promise<PantallaAyuda> {
    return this.ayuda.ver(tareaId);
  }

  async gesto(
    auth: ContextoAuth,
    tareaId: string,
    g: GestoAyuda,
    cliente: InfoCliente,
  ): Promise<PantallaAyuda | null> {
    const r = await this.ayuda.gesto(tareaId, g);
    if (g.tipo === 'listo' || g.tipo === 'cancelar' || g.tipo === 'tomar') {
      // Solo que se pulsó, nunca lo que se escribió ni la imagen.
      await this.auditoria.registrar({
        actorId: auth.usuario.id,
        accion:
          g.tipo === 'listo'
            ? 'robot.ayuda_lista'
            : g.tipo === 'tomar'
              ? 'robot.control_tomado'
              : 'robot.ayuda_cancelada',
        entidad: 'tarea_robot',
        entidadId: tareaId,
        cliente,
      });
    }
    return r;
  }

  // ── Trabajo ────────────────────────────────────────────────────────────────

  /** Hace las tareas en cola, una a la vez, con una pausa al azar entre cuentas. */
  private async procesar() {
    if (this.corriendo) return;
    this.corriendo = true;
    try {
      let anterior: string | null = null;
      for (;;) {
        const sig = await this.prisma.tareaRobot.findFirst({
          where: { estado: 'en_cola' },
          orderBy: { creadoEn: 'asc' },
        });
        if (!sig) break;
        if (anterior && anterior !== sig.cuentaId) {
          const [min, max] = this.pausaEntreCuentas;
          await new Promise((r) => setTimeout(r, Math.round(min + Math.random() * (max - min))));
        }
        anterior = sig.cuentaId;
        await this.ejecutar(sig).catch((err) => {
          this.log.warn(`Tarea del robot falló: ${(err as Error)?.name ?? 'error'}`);
        });
      }
    } finally {
      this.corriendo = false;
    }
  }

  private async ejecutar(t: TareaRobot) {
    const tomada = await this.prisma.tareaRobot.updateMany({
      where: { id: t.id, estado: 'en_cola' },
      data: { estado: 'trabajando', mensaje: null },
    });
    if (!tomada.count) return;
    const plataforma = t.plataforma as PlataformaRobot;
    const cuenta = await this.prisma.cuentaServicio.findUnique({
      where: { id: t.cuentaId },
      select: {
        id: true,
        usuarioCifrado: true,
        claveCifrada: true,
        facturaEn: true,
        sesionRobot: true,
      },
    });
    if (!cuenta) return;
    const correo = this.cifrador
      .descifrar(cuenta.usuarioCifrado, contextoUsuario(cuenta.id))
      .trim()
      .toLowerCase();
    const clave = this.cifrador.descifrar(cuenta.claveCifrada, contextoClave(cuenta.id));
    let sesion: string | null = null;
    try {
      sesion = cuenta.sesionRobot
        ? this.cifrador.descifrar(cuenta.sesionRobot.sesionCifrada, ctxSesion(cuenta.id))
        : null;
    } catch {
      sesion = null;
    }
    let datos: DatosTarea = {};
    try {
      datos = t.datosCifrados
        ? (JSON.parse(this.cifrador.descifrar(t.datosCifrados, ctxDatos(t.id))) as DatosTarea)
        : {};
    } catch {
      datos = {};
    }
    const d: DatosCuenta = {
      correo,
      clave,
      pedirCodigo: (desde) => this.buscarCodigo(plataforma, cuenta.id, correo, desde),
      pinDe: async (nombre) => {
        const perfiles = await this.prisma.perfilCuenta.findMany({
          where: { cuentaId: cuenta.id, pinCifrado: { not: null } },
          select: { id: true, nombre: true, pinCifrado: true },
          orderBy: { numero: 'asc' },
        });
        const p = perfiles.find((x) => nombreComparable(x.nombre) === nombreComparable(nombre));
        if (!p?.pinCifrado) return null;
        try {
          return this.cifrador.descifrar(p.pinCifrado, contextoPin(p.id));
        } catch {
          return null;
        }
      },
    };

    try {
      const { resultado, sesion: nueva } = await this.robot.trabajar(
        {
          tareaId: t.id,
          plataforma,
          sesion,
          entorno: await this.entorno(plataforma),
          datos: d,
          alPedirAyuda: async (mensaje) => {
            await this.prisma.tareaRobot.update({
              where: { id: t.id },
              data: { estado: 'esperando_ayuda', mensaje: mensaje.slice(0, 300) },
            });
          },
          aprendido: await this.aprendido(plataforma),
          alAprender: (paso, texto) => this.aprender(plataforma, paso, texto),
          alSeguir: async () => {
            await this.prisma.tareaRobot.updateMany({
              where: { id: t.id, estado: 'esperando_ayuda' },
              data: { estado: 'trabajando', mensaje: null },
            });
          },
        },
        (a, n) => this.hacer(t, a, n, d, datos),
      );
      await this.guardarSesion(cuenta.id, plataforma, nueva);
      await this.terminar(t, cuenta, resultado);
    } catch (err) {
      const e = err instanceof ErrorCuenta ? err : null;
      await this.prisma.tareaRobot.update({
        where: { id: t.id },
        data: {
          estado: e?.motivo === 'CANCELADA' ? 'cancelada' : 'error',
          mensaje: (e?.message ?? 'No se pudo terminar el trabajo.').slice(0, 300),
          diagnostico: (e?.diagnostico ?? undefined) as Prisma.InputJsonValue | undefined,
          terminadaEn: new Date(),
          // La clave o el PIN pedidos ya no hacen falta.
          datosCifrados: null,
        },
      });
      // Si la clave de la web no sirve, la sesión guardada tampoco.
      if (e?.motivo === 'CLAVE_INCORRECTA' || e?.motivo === 'ENTRADA') {
        await this.prisma.sesionRobot.deleteMany({ where: { cuentaId: cuenta.id } });
      }
    }
  }

  private async guardarSesion(cuentaId: string, plataforma: PlataformaRobot, sesion: string) {
    const sesionCifrada = this.cifrador.cifrar(sesion, ctxSesion(cuentaId));
    await this.prisma.sesionRobot.upsert({
      where: { cuentaId },
      create: { cuentaId, plataforma, sesionCifrada },
      update: { plataforma, sesionCifrada },
    });
  }

  /** Lo que hace el robot dentro de la plataforma; devuelve lo que hay que anotar. */
  private async hacer(
    t: TareaRobot,
    a: AdaptadorPlataforma,
    n: Navegante,
    d: DatosCuenta,
    datos: DatosTarea,
  ): Promise<Resultado> {
    const tipo = t.tipo as TipoTareaRobot;
    const perfiles = async () => a.perfiles(n, d);
    const falta = (que: string) =>
      new ErrorCuenta('NO_SE_PUDO', `Faltan datos para ${que}. Pídelo de nuevo.`);
    switch (tipo) {
      case 'revisar': {
        const p = await a.leer(n, d);
        const l = leerCuenta(a.plataforma, p.textoCuenta);
        const lectura: LecturaPlataforma = {
          ...l,
          perfiles: p.perfiles,
          dispositivos: p.dispositivos,
        };
        return {
          lectura,
          mensaje:
            l.situacion === 'desconocida'
              ? 'Entró, pero no se reconoció el estado de la suscripción. Revisa «Lo que vio».'
              : l.vencimiento
                ? null
                : 'Entró, pero no se encontró la fecha de vencimiento.',
          diagnostico: p.vista ?? (await n.diagnostico('leida')),
        };
      }
      case 'cambiar_clave': {
        if (!datos.clave) throw falta('cambiar la contraseña');
        await a.cambiarClave(n, d, datos.clave);
        // Lo que sigue en esta sesión ya usa la clave nueva.
        d.clave = datos.clave;
        return { claveNueva: datos.clave, mensaje: 'Contraseña cambiada y guardada en la web.' };
      }
      case 'cerrar_sesiones':
        await a.cerrarSesiones(n, d);
        return { mensaje: 'Se sacaron todos los dispositivos.' };
      case 'crear_perfil': {
        if (!datos.nombre) throw falta('crear el perfil');
        await a.crearPerfil(n, d, datos.nombre);
        const lista = await perfiles();
        if (!tienePerfil(lista, datos.nombre)) {
          throw await n.error(
            'NO_SE_PUDO',
            `No apareció el perfil «${datos.nombre}» en la lista.`,
            'sin_perfil_nuevo',
          );
        }
        return { perfiles: lista, nombrePanel: datos.nombre, mensaje: 'Perfil creado.' };
      }
      case 'editar_perfil': {
        if (!datos.nombre || !datos.nombreWeb) throw falta('cambiar el nombre');
        await a.editarPerfil(n, d, datos.nombreWeb, datos.nombre);
        const lista = await perfiles();
        if (!tienePerfil(lista, datos.nombre)) {
          throw await n.error(
            'NO_SE_PUDO',
            `No apareció el perfil con el nombre «${datos.nombre}».`,
            'sin_nombre_nuevo',
          );
        }
        return { perfiles: lista, nombrePanel: datos.nombre, mensaje: 'Nombre cambiado.' };
      }
      case 'borrar_perfil': {
        if (!datos.nombreWeb) throw falta('borrar el perfil');
        await a.borrarPerfil(n, d, datos.nombreWeb);
        const lista = await perfiles();
        if (tienePerfil(lista, datos.nombreWeb)) {
          throw await n.error(
            'NO_SE_PUDO',
            `El perfil «${datos.nombreWeb}» sigue en la lista.`,
            'perfil_sigue',
          );
        }
        return { perfiles: lista, mensaje: 'Perfil borrado de la plataforma.' };
      }
      case 'poner_pin': {
        if (!datos.nombreWeb || !datos.pin) throw falta('poner el PIN');
        await a.ponerPin(n, d, datos.nombreWeb, datos.pin);
        const lista = await perfiles();
        const p = lista.find(
          (x) => nombreComparable(x.nombre) === nombreComparable(datos.nombreWeb!),
        );
        if (p && p.conPin === false) {
          throw await n.error('NO_SE_PUDO', 'El perfil sigue sin PIN.', 'sin_pin');
        }
        return { perfiles: lista, pin: datos.pin, mensaje: 'PIN puesto.' };
      }
      case 'quitar_pin': {
        if (!datos.nombreWeb) throw falta('quitar el PIN');
        await a.quitarPin(n, d, datos.nombreWeb);
        const lista = await perfiles();
        const p = lista.find(
          (x) => nombreComparable(x.nombre) === nombreComparable(datos.nombreWeb!),
        );
        if (p && p.conPin === true) {
          throw await n.error('NO_SE_PUDO', 'El perfil sigue con PIN.', 'con_pin');
        }
        return { perfiles: lista, pin: null, mensaje: 'PIN quitado.' };
      }
    }
  }

  /** Anota el resultado y, si hubo un cambio confirmado, lo pone en el panel. */
  private async terminar(
    t: TareaRobot,
    cuenta: { id: string; facturaEn: Date | null },
    r: Resultado,
  ) {
    const lectura: LecturaPlataforma | null =
      r.lectura ??
      (r.perfiles
        ? {
            situacion: 'desconocida',
            plan: null,
            vencimiento: null,
            perfiles: r.perfiles,
            dispositivos: null,
          }
        : null);
    const aplicar =
      t.tipo === 'revisar' &&
      !!r.lectura &&
      fechaAplicable(r.lectura) &&
      dia(cuenta.facturaEn) !== r.lectura.vencimiento;
    await this.prisma.$transaction(async (tx) => {
      if (aplicar && r.lectura?.vencimiento) {
        await tx.cuentaServicio.update({
          where: { id: cuenta.id },
          data: { facturaEn: new Date(`${r.lectura.vencimiento}T00:00:00.000Z`) },
        });
        await this.auditoria.registrar(
          {
            actorId: t.pedidaPorId,
            accion: 'cuenta.vencimiento_robot',
            entidad: 'cuenta_servicio',
            entidadId: cuenta.id,
            antes: { facturaEn: dia(cuenta.facturaEn) },
            despues: { facturaEn: r.lectura.vencimiento, plataforma: t.plataforma },
          },
          tx,
        );
      }
      if (r.claveNueva) {
        await tx.cuentaServicio.update({
          where: { id: cuenta.id },
          data: { claveCifrada: this.cifrador.cifrar(r.claveNueva, contextoClave(cuenta.id)) },
        });
        // Los clientes de la cuenta reciben el aviso de la clave nueva.
        await encolarAvisoDatos(tx, cuenta.id, null, ['clave']);
        await this.auditoria.registrar(
          {
            actorId: t.pedidaPorId,
            accion: 'cuenta.clave_cambiada_robot',
            entidad: 'cuenta_servicio',
            entidadId: cuenta.id,
            despues: { plataforma: t.plataforma },
          },
          tx,
        );
      }
      if (t.perfilId && (r.nombrePanel !== undefined || r.pin !== undefined)) {
        const p = await tx.perfilCuenta.findFirst({
          where: { id: t.perfilId, cuentaId: cuenta.id },
          select: { id: true, nombre: true, estado: true },
        });
        if (p) {
          const data: Prisma.PerfilCuentaUpdateInput = {};
          const cambios: ('nombre' | 'pin')[] = [];
          if (r.nombrePanel && r.nombrePanel !== p.nombre) {
            data.nombre = r.nombrePanel.slice(0, 40);
            cambios.push('nombre');
          }
          if (r.pin !== undefined) {
            data.pinCifrado =
              r.pin === null ? null : this.cifrador.cifrar(r.pin, contextoPin(p.id));
            cambios.push('pin');
          }
          if (cambios.length) {
            await tx.perfilCuenta.update({ where: { id: p.id }, data });
            if (p.estado === 'asignado') await encolarAvisoDatos(tx, cuenta.id, p.id, cambios);
            await this.auditoria.registrar(
              {
                actorId: t.pedidaPorId,
                accion: 'perfil_cuenta.cambiado_robot',
                entidad: 'perfil_cuenta',
                entidadId: p.id,
                // Solo qué cambió, nunca el PIN.
                despues: { cambios, plataforma: t.plataforma },
              },
              tx,
            );
          }
        }
      }
      await tx.tareaRobot.update({
        where: { id: t.id },
        data: {
          estado: 'lista',
          mensaje: r.mensaje?.slice(0, 300) ?? null,
          lectura: (lectura ?? undefined) as Prisma.InputJsonValue | undefined,
          fechaAplicada: aplicar,
          fechaAnterior: aplicar ? cuenta.facturaEn : null,
          diagnostico: (r.diagnostico ?? undefined) as Prisma.InputJsonValue | undefined,
          terminadaEn: new Date(),
          datosCifrados: null,
        },
      });
    });
  }

  /**
   * Último código que mandó la plataforma a `correo` desde `desde`, en cualquier buzón
   * activo. Si no está y la cuenta es del proveedor (Iker), se le pide al proveedor.
   */
  private async buscarCodigo(
    plataforma: PlataformaRobot,
    cuentaId: string,
    correo: string,
    desde: Date,
  ): Promise<string | null> {
    const buzones = await this.prisma.buzonCodigos.findMany({ where: { activo: true } });
    const hallados: { fecha: Date; codigo: string }[] = [];
    await Promise.all(
      buzones.map(async (b) => {
        const correos = await this.lector
          .buscar(
            {
              host: b.host,
              puerto: b.puerto,
              seguro: b.seguro,
              usuario: this.cifrador.descifrar(b.usuarioCifrado, contextoUsuarioBuzon(b.id)),
              clave: this.cifrador.descifrar(b.claveCifrada, contextoClaveBuzon(b.id)),
              carpeta: b.carpeta,
            },
            correo,
            desde,
          )
          .catch(() => []);
        for (const c of correos) {
          if (!esCorreoCodigo(plataforma, c.de, c.asunto)) continue;
          const plano = c.texto?.trim() ? c.texto : c.html ? textoDeHtml(c.html) : '';
          const codigo = codigoDelCorreo(c.asunto, plano);
          if (codigo) hallados.push({ fecha: c.fecha, codigo });
        }
      }),
    );
    hallados.sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
    if (hallados[0]) return hallados[0].codigo;
    // Al proveedor se le pregunta como mucho cada 30 s (su panel es lento y tiene límites).
    const ultima = this.consultasProveedor.get(cuentaId) ?? 0;
    if (Date.now() - ultima < 30_000) return null;
    this.consultasProveedor.set(cuentaId, Date.now());
    return this.conector.codigoParaRobot(cuentaId).catch(() => null);
  }
}

interface Resultado {
  lectura?: LecturaPlataforma;
  perfiles?: PerfilWeb[];
  mensaje: string | null;
  diagnostico?: DiagnosticoRobot;
  claveNueva?: string;
  /** Nombre que queda en el perfil del panel. */
  nombrePanel?: string;
  /** PIN que queda en el perfil del panel (null: sin PIN). */
  pin?: string | null;
}
