import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Prisma, PrismaClient, RobotPc, TareaRobot } from '@nv/db';
import {
  type CuentaRobotPublica,
  type DiagnosticoRobot,
  type EstadoTareaRobot,
  type FinTareaPc,
  type GestoAyuda,
  type LecturaPlataforma,
  type ListaRobotPublica,
  NOMBRE_PLATAFORMA_ROBOT,
  type PantallaAyuda,
  type PcVinculada,
  type PedirTareaRobotEntrada,
  type PlataformaRobot,
  type PruebaProxySpotify,
  type RevisarPlataformaEntrada,
  type RobotPcPublico,
  type SalidaPlataforma,
  type TareaPc,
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
import type { DatosCuenta } from './adaptador.js';
import { AyudaEnVivo } from './ayuda-en-vivo.js';
import {
  claveNueva,
  codigoDelCorreo,
  compararPerfiles,
  esCorreoCodigo,
  fechaAplicable,
  nombreComparable,
} from './leer-plataformas.js';
import { ErrorCuenta } from './navegante.js';
import { type DatosTarea, hacerTarea, type Resultado } from './hacer-tarea.js';
import { RobotPlataformas } from './robot-plataformas.js';
import { comandoTunel, conSalida, esSalida } from './salida-robot.js';

const ctxDatos = (tareaId: string) => `robot:${tareaId}:datos`;
const ctxSesion = (cuentaId: string) => `robot:${cuentaId}:sesion`;
/** El proxy es el mismo que se guarda en Revisión de Spotify. */
const CTX_PROXY_SPOTIFY = 'spotify:proxy';
const PENDIENTES: EstadoTareaRobot[] = ['en_cola', 'trabajando', 'esperando_ayuda'];
const EN_CURSO: EstadoTareaRobot[] = ['trabajando', 'esperando_ayuda'];
/** Una PC cuenta como conectada si preguntó por tareas hace menos de esto. */
const PC_CONECTADA_MS = 2 * 60_000;
const hashLlave = (llave: string) => createHash('sha256').update(llave, 'utf8').digest('hex');
/** Salida de una plataforma: las del servidor o «pc» (Robot en tu PC). */
const salidaPlataforma = (valor: string | null | undefined): SalidaPlataforma =>
  valor === 'pc' ? 'pc' : esSalida(valor);
type TareaConPc = TareaRobot & { robotPc?: { nombre: string } | null };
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
    // Las de las plataformas que trabajan en una PC siguen: la PC no se reinició.
    const enPc = await this.plataformasEnPc().catch(() => [] as string[]);
    await this.prisma.tareaRobot
      .updateMany({
        where: { estado: { in: PENDIENTES }, robotPcId: null, plataforma: { notIn: enPc } },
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
    salida: SalidaPlataforma,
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
    // Si dejó de ser «pc», el servidor sigue con lo que quedó en cola.
    if (salida !== 'pc') void this.procesar();
    return this.listar(plataforma);
  }

  /** Sale como saldría el robot y dice con qué IP y país se ve, sin entrar a la plataforma. */
  async probarSalida(plataforma: PlataformaRobot): Promise<PruebaProxySpotify> {
    const conf = await this.prisma.configRobot.findUnique({ where: { plataforma } });
    if (salidaPlataforma(conf?.salida) === 'pc') {
      return {
        ok: false,
        ip: null,
        pais: null,
        error: 'Con «Mi PC» el robot sale por el internet de tu PC: se ve al abrir NV Robot.',
      };
    }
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

  private publicaTarea(t: TareaConPc): TareaRobotPublica {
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
      enPc: t.robotPc?.nombre ?? null,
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
          tareasRobot: {
            orderBy: { creadoEn: 'desc' },
            take: TAREAS_POR_CUENTA,
            include: { robotPc: { select: { nombre: true } } },
          },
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
      salida: salidaPlataforma(conf?.salida),
      pcs: await this.listarPcs(),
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
    } else if (t.robotPcId && EN_CURSO.includes(t.estado as EstadoTareaRobot)) {
      // La PC lo ve y se detiene; lo que avise después ya no cuenta.
      await this.prisma.tareaRobot.update({
        where: { id: t.id },
        data: {
          estado: 'cancelada',
          mensaje: 'Cancelada desde el panel.',
          terminadaEn: new Date(),
          datosCifrados: null,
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
        // Las plataformas en «pc» las toma el programa de la PC, no el servidor.
        const enPc = await this.plataformasEnPc();
        const sig = await this.prisma.tareaRobot.findFirst({
          where: { estado: 'en_cola', plataforma: { notIn: enPc } },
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
    const s = await this.secretos(t);
    if (!s) return;
    const { cuenta, correo, clave, sesion, datos } = s;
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
        (a, n) => hacerTarea(t.tipo as TipoTareaRobot, a, n, d, datos),
      );
      await this.guardarSesion(cuenta.id, plataforma, nueva);
      await this.terminar(t, cuenta, resultado);
    } catch (err) {
      const e = err instanceof ErrorCuenta ? err : null;
      await this.fallo(t.id, cuenta.id, {
        motivo: e?.motivo ?? 'NO_SE_PUDO',
        mensaje: e?.message ?? 'No se pudo terminar el trabajo.',
        diagnostico: e?.diagnostico ?? null,
      });
    }
  }

  /** La cuenta y los datos de la tarea, descifrados (solo en memoria). */
  private async secretos(t: TareaRobot) {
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
    if (!cuenta) return null;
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
    return { cuenta, correo, clave, sesion, datos };
  }

  /** Anota que la tarea no se pudo hacer (o se canceló). */
  private async fallo(
    tareaId: string,
    cuentaId: string,
    e: { motivo: string; mensaje: string; diagnostico: DiagnosticoRobot | null },
  ) {
    await this.prisma.tareaRobot.update({
      where: { id: tareaId },
      data: {
        estado: e.motivo === 'CANCELADA' ? 'cancelada' : 'error',
        mensaje: e.mensaje.slice(0, 300),
        diagnostico: (e.diagnostico ?? undefined) as Prisma.InputJsonValue | undefined,
        terminadaEn: new Date(),
        // La clave o el PIN pedidos ya no hacen falta.
        datosCifrados: null,
      },
    });
    // Si la clave de la web no sirve, la sesión guardada tampoco.
    if (e.motivo === 'CLAVE_INCORRECTA' || e.motivo === 'ENTRADA') {
      await this.prisma.sesionRobot.deleteMany({ where: { cuentaId } });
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

  // ── Robot en tu PC ─────────────────────────────────────────────────────────

  /** Plataformas cuyas tareas hace el programa de una PC. */
  private async plataformasEnPc(): Promise<string[]> {
    const filas = await this.prisma.configRobot.findMany({
      where: { salida: 'pc' },
      select: { plataforma: true },
    });
    return filas.map((f) => f.plataforma);
  }

  async listarPcs(): Promise<RobotPcPublico[]> {
    const filas = await this.prisma.robotPc.findMany({
      where: { revocadaEn: null },
      orderBy: { creadoEn: 'asc' },
    });
    const ahora = Date.now();
    return filas.map((f) => ({
      id: f.id,
      nombre: f.nombre,
      creadaEn: f.creadoEn.toISOString(),
      ultimaVezEn: iso(f.ultimaVezEn),
      conectada: !!f.ultimaVezEn && ahora - f.ultimaVezEn.getTime() < PC_CONECTADA_MS,
    }));
  }

  /** Vincula una PC. La llave se muestra una sola vez; se guarda solo su SHA-256. */
  async vincularPc(auth: ContextoAuth, nombre: string, cliente: InfoCliente): Promise<PcVinculada> {
    const activas = await this.prisma.robotPc.count({ where: { revocadaEn: null } });
    if (activas >= 10) {
      throw new ErrorApp(409, 'DEMASIADAS_PCS', 'Ya hay 10 PCs vinculadas. Quita alguna primero.');
    }
    const llave = `nvpc_${randomBytes(32).toString('base64url')}`;
    const pc = await this.prisma.robotPc.create({
      data: { nombre, llaveHash: hashLlave(llave), creadoPorId: auth.usuario.id },
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.pc_vinculada',
      entidad: 'robot_pc',
      entidadId: pc.id,
      despues: { nombre },
      cliente,
    });
    return { id: pc.id, nombre: pc.nombre, llave };
  }

  /** Quita una PC: su llave deja de servir (no se borra, queda marcada). */
  async quitarPc(auth: ContextoAuth, id: string, cliente: InfoCliente) {
    const pc = await this.prisma.robotPc.findFirst({ where: { id, revocadaEn: null } });
    if (!pc) throw Errores.noEncontrado('La PC');
    await this.prisma.robotPc.update({ where: { id }, data: { revocadaEn: new Date() } });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.pc_quitada',
      entidad: 'robot_pc',
      entidadId: id,
      antes: { nombre: pc.nombre },
      cliente,
    });
    return this.listarPcs();
  }

  /** La PC dueña de esa llave (y anota que está conectada). */
  async pcDeLlave(llave: string | undefined): Promise<RobotPc> {
    const pc =
      llave && /^nvpc_[\w-]{40,60}$/.test(llave)
        ? await this.prisma.robotPc.findFirst({
            where: { llaveHash: hashLlave(llave), revocadaEn: null },
          })
        : null;
    if (!pc) {
      throw new ErrorApp(401, 'PC_NO_VINCULADA', 'Esta PC no está vinculada. Vincúlala de nuevo.');
    }
    await this.prisma.robotPc.update({ where: { id: pc.id }, data: { ultimaVezEn: new Date() } });
    return pc;
  }

  /**
   * La PC pide trabajo: le toca la tarea más vieja en cola de las plataformas en «pc».
   * Si la PC tenía una a medias, es que se cerró: esa queda con aviso.
   */
  async tomarPc(pc: RobotPc): Promise<TareaPc | null> {
    const viejas = await this.prisma.tareaRobot.findMany({
      where: { robotPcId: pc.id, estado: { in: EN_CURSO } },
      select: { id: true, cuentaId: true },
    });
    for (const v of viejas) {
      await this.fallo(v.id, v.cuentaId, {
        motivo: 'NO_SE_PUDO',
        mensaje: 'Se cerró NV Robot en la PC antes de terminar. Vuelve a pedirlo.',
        diagnostico: null,
      });
    }
    const enPc = await this.plataformasEnPc();
    if (!enPc.length) return null;
    for (let intento = 0; intento < 5; intento++) {
      const sig = await this.prisma.tareaRobot.findFirst({
        where: { estado: 'en_cola', plataforma: { in: enPc } },
        orderBy: { creadoEn: 'asc' },
      });
      if (!sig) return null;
      const tomada = await this.prisma.tareaRobot.updateMany({
        where: { id: sig.id, estado: 'en_cola' },
        data: { estado: 'trabajando', mensaje: null, robotPcId: pc.id },
      });
      if (!tomada.count) continue;
      const s = await this.secretos(sig);
      if (!s) continue;
      const plataforma = sig.plataforma as PlataformaRobot;
      return {
        id: sig.id,
        plataforma,
        tipo: sig.tipo as TipoTareaRobot,
        correo: s.correo,
        clave: s.clave,
        sesion: s.sesion,
        datos: s.datos,
        pines: await this.pines(s.cuenta.id),
        aprendido: await this.aprendido(plataforma),
      };
    }
    return null;
  }

  /** PIN guardados de los perfiles de la cuenta (para entrar a un perfil con PIN). */
  private async pines(cuentaId: string) {
    const perfiles = await this.prisma.perfilCuenta.findMany({
      where: { cuentaId, pinCifrado: { not: null } },
      select: { id: true, nombre: true, pinCifrado: true },
      orderBy: { numero: 'asc' },
    });
    const r: { nombre: string; pin: string }[] = [];
    for (const p of perfiles) {
      try {
        r.push({
          nombre: p.nombre,
          pin: this.cifrador.descifrar(p.pinCifrado!, contextoPin(p.id)),
        });
      } catch {
        // Un PIN que no se puede leer no se manda.
      }
    }
    return r;
  }

  /** La tarea que esta PC está haciendo (o null si ya no le toca: cancelada o terminada). */
  private async tareaDePc(pc: RobotPc, id: string) {
    return this.prisma.tareaRobot.findFirst({
      where: { id, robotPcId: pc.id, estado: { in: EN_CURSO } },
    });
  }

  async estadoPc(pc: RobotPc, id: string): Promise<{ sigue: boolean }> {
    return { sigue: !!(await this.tareaDePc(pc, id)) };
  }

  /** La PC espera a que la persona resuelva algo en su Chrome. */
  async ayudaPc(pc: RobotPc, id: string, mensaje: string, espera: boolean) {
    const t = await this.tareaDePc(pc, id);
    if (!t) return { sigue: false };
    await this.prisma.tareaRobot.update({
      where: { id: t.id },
      data: espera
        ? {
            estado: 'esperando_ayuda',
            mensaje: `En la PC «${pc.nombre}»: ${mensaje}`.slice(0, 300),
          }
        : { estado: 'trabajando', mensaje: null },
    });
    return { sigue: true };
  }

  async codigoPc(pc: RobotPc, id: string, desde: Date): Promise<{ codigo: string | null }> {
    const t = await this.tareaDePc(pc, id);
    if (!t) return { codigo: null };
    const cuenta = await this.prisma.cuentaServicio.findUnique({
      where: { id: t.cuentaId },
      select: { usuarioCifrado: true },
    });
    if (!cuenta) return { codigo: null };
    const correo = this.cifrador
      .descifrar(cuenta.usuarioCifrado, contextoUsuario(t.cuentaId))
      .trim()
      .toLowerCase();
    const codigo = await this.buscarCodigo(
      t.plataforma as PlataformaRobot,
      t.cuentaId,
      correo,
      desde,
    ).catch(() => null);
    return { codigo };
  }

  async aprenderPc(pc: RobotPc, id: string, paso: string, texto: string) {
    const t = await this.tareaDePc(pc, id);
    if (t) await this.aprender(t.plataforma as PlataformaRobot, paso, texto);
    return { ok: !!t };
  }

  /**
   * La PC terminó. Lo que se guarda en el panel (clave nueva, PIN, nombre) sale de lo que
   * pidió el equipo, no de lo que diga la PC: de ella solo cuenta que salió bien y lo leído.
   */
  async finPc(pc: RobotPc, id: string, fin: FinTareaPc): Promise<{ ok: boolean }> {
    const t = await this.tareaDePc(pc, id);
    if (!t) return { ok: false };
    if ('error' in fin) {
      await this.fallo(t.id, t.cuentaId, {
        motivo: fin.error.motivo,
        mensaje: fin.error.mensaje,
        diagnostico: fin.error.diagnostico ?? null,
      });
      return { ok: true };
    }
    const s = await this.secretos(t);
    if (!s) return { ok: false };
    const r = fin.resultado;
    const tipo = t.tipo as TipoTareaRobot;
    const resultado: Resultado = {
      mensaje: r.mensaje,
      lectura: tipo === 'revisar' ? r.lectura : undefined,
      perfiles: r.perfiles,
      diagnostico: r.diagnostico ?? undefined,
    };
    if (tipo === 'cambiar_clave') {
      if (!s.datos.clave) return { ok: false };
      resultado.claveNueva = s.datos.clave;
    }
    if (tipo === 'crear_perfil' || tipo === 'editar_perfil') resultado.nombrePanel = s.datos.nombre;
    if (tipo === 'poner_pin') resultado.pin = s.datos.pin;
    if (tipo === 'quitar_pin') resultado.pin = null;
    await this.guardarSesion(t.cuentaId, t.plataforma as PlataformaRobot, fin.sesion);
    await this.terminar(t, s.cuenta, resultado);
    return { ok: true };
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
