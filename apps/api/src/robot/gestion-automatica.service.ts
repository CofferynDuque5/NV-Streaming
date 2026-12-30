import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Prisma, PrismaClient, RobotPc, TareaRobot } from '@nv/db';
import {
  type CancelarPcEntrada,
  type CuentaListaPc,
  type CuentaPcPublica,
  type CuentaRobotPublica,
  type DiagnosticoRobot,
  type EstadoTareaRobot,
  type FinTareaPc,
  type LecturaPlataforma,
  type ListaRobotPublica,
  CLAVE_POR_ENLACE,
  type EstadoCambioClave,
  esCuentaIndividual,
  NOMBRE_PLATAFORMA_ROBOT,
  paisDeCorreo,
  PLATAFORMAS_NV_ROBOT,
  PLATAFORMAS_ROBOT,
  type PcVinculada,
  type PedirTareaPcEntrada,
  type PedirTareaRobotEntrada,
  type PlataformaRobot,
  type ProgramaPc,
  type RevisarPlataformaEntrada,
  type RobotPcPublico,
  type TareaPc,
  type TareaRobotPublica,
  MAX_TAREAS_PC,
  TIPOS_NV_ROBOT,
  TIPOS_TAREA_ROBOT,
  type TipoTareaRobot,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { contextoClaveBuzon, contextoUsuarioBuzon } from '../codigos/codigos.service.js';
import { ConectorCodigosService, esEnlaceClaveNetflix } from '../codigos/conector.service.js';
import { enlacesDe, textoDeHtml } from '../codigos/extraer.js';
import { LectorImap } from '../codigos/lector-imap.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { encolarAvisoDatos } from '../cuentas/aviso-datos.js';
import { inicioDiaCaracas } from '../automatizaciones/horario.js';
import { SuscripcionesService } from '../suscripciones/suscripciones.service.js';
import {
  contextoClave,
  contextoClaveMiembro,
  contextoMiembro,
  contextoPin,
  contextoUsuario,
  dia,
} from '../cuentas/cuentas-comun.js';
import { CuentasService } from '../cuentas/cuentas.service.js';
import {
  claveCorte,
  claveNueva,
  codigoDelCorreo,
  compararPerfiles,
  nombreEnPlataforma,
  esCorreoCodigo,
  fechaAplicable,
} from './leer-plataformas.js';
import type { DatosTarea, Resultado } from './hacer-tarea.js';

const ctxDatos = (tareaId: string) => `robot:${tareaId}:datos`;
const ctxSesion = (cuentaId: string) => `robot:${cuentaId}:sesion`;
const PENDIENTES: EstadoTareaRobot[] = ['en_cola', 'trabajando', 'esperando_ayuda'];
const EN_CURSO: EstadoTareaRobot[] = ['trabajando', 'esperando_ayuda'];
/** Una PC cuenta como conectada si preguntó por tareas hace menos de esto. */
const PC_CONECTADA_MS = 2 * 60_000;
const hashLlave = (llave: string) => createHash('sha256').update(llave, 'utf8').digest('hex');
const esProgramaPc = (v: string): ProgramaPc => (v === 'nv_access' ? 'nv_access' : 'nv_robot');
/** Plataformas que puede tomar cada programa (NV Robot solo sabe Disney+ y Prime Video). */
const plataformasDe = (programa: ProgramaPc): readonly string[] =>
  programa === 'nv_access' ? PLATAFORMAS_ROBOT : PLATAFORMAS_NV_ROBOT;
type TareaConPc = TareaRobot & { robotPc?: { nombre: string } | null };
/** Cuántas tareas se muestran por cuenta. */
const TAREAS_POR_CUENTA = 8;

/** Palabras del nombre del servicio que lo hacen de cada plataforma. */
const NOMBRES_SERVICIO: Record<PlataformaRobot, string[]> = {
  disney: ['disney'],
  prime: ['prime', 'amazon'],
  netflix: ['netflix'],
  max: ['hbo', 'max'],
  paramount: ['paramount'],
  crunchyroll: ['crunchyroll'],
  vix: ['vix'],
  youtube: ['youtube'],
  apple: ['apple'],
  spotify: ['spotify'],
  chatgpt: ['chatgpt', 'openai'],
};

/**
 * Plataformas donde «Cortar cliente» cambia la contraseña de toda la cuenta (no hay PIN por
 * perfil): el panel corta primero con «Nueva contraseña» y el robot la pone en la web.
 */
const CORTE_CON_CLAVE: readonly PlataformaRobot[] = ['spotify', 'apple', 'chatgpt'];
export const corteConClave = (p: string): boolean =>
  (CORTE_CON_CLAVE as readonly string[]).includes(p);

/**
 * «Cambiar contraseña» que NV ACCESS hace con el enlace de restablecer (Netflix): con la
 * NVPN encendida en el país de la cuenta, pide el enlace en la web, el panel se lo saca de
 * los buzones (POST tareas/:id/enlace) y la PC crea ahí la clave que inventó el panel.
 */
export const claveConEnlace = (p: string, tipo: string): boolean =>
  tipo === 'cambiar_clave' && (CLAVE_POR_ENLACE as readonly string[]).includes(p);

/** Suscripciones con las que el cliente puede pedir el cambio de clave. */
const VIGENTES_CAMBIO: readonly string[] = ['activa', 'en_gracia'];
/** Cambios de clave que se pueden pedir al día en una misma cuenta (sumando a todos). */
const CAMBIOS_CLAVE_DIA = 10;

/** Cuánto se guarda la clave de un cambio con enlace que falló, para reintentar con la misma. */
const REUSO_CLAVE_MS = 48 * 60 * 60 * 1000;

/** Qué servicios cuentan como cada plataforma (por el nombre del servicio). */
export function filtroServicio(plataforma: PlataformaRobot): Prisma.ServicioWhereInput {
  return {
    OR: NOMBRES_SERVICIO[plataforma].map((n) => ({
      nombre: { contains: n, mode: 'insensitive' as const },
    })),
  };
}

/** La plataforma del robot que corresponde a un servicio (por su nombre), o null. */
export function plataformaDeServicio(nombre: string): PlataformaRobot | null {
  const n = nombre.toLowerCase();
  // Primero las de nombre más específico («HBO Max» antes que algo con «max»).
  for (const p of PLATAFORMAS_ROBOT) if (NOMBRES_SERVICIO[p].some((w) => n.includes(w))) return p;
  return null;
}

function detalleDe(e: PedirTareaRobotEntrada | PedirTareaPcEntrada): string | null {
  switch (e.tipo) {
    case 'crear_perfil':
      return e.nombre;
    case 'editar_perfil':
      return `${e.nombreWeb} → ${e.nombre}`;
    case 'borrar_perfil':
    case 'poner_pin':
    case 'quitar_pin':
    case 'cortar_cliente':
      return e.nombreWeb;
    case 'unir_plan':
      return e.nombreWeb ?? null;
    case 'flujo':
      return e.nombre;
    case 'cerrar_dispositivos':
      return e.nombreWeb ?? 'sin perfil';
    case 'activar_tv':
      return `${/^\d{8}$/.test(e.codigo) ? `${e.codigo.slice(0, 4)}-${e.codigo.slice(4)}` : e.codigo}${e.cliente ? ` · ${e.cliente}` : ''}`;
    default:
      return null;
  }
}

/** Candado de Postgres para repartir tareas de a una (número fijo cualquiera). */
const CANDADO_TOMAR = 7_313_001;

/**
 * Gestión automática: el equipo pide tareas y las hace el programa de una PC vinculada
 * (NV ACCESS o NV Robot), que las toma por /robot-pc. El servidor no entra a las
 * plataformas: guarda las tareas cifradas, se las da a una sola PC y anota el resultado.
 * Al revisar, si la cuenta está al día, actualiza la fecha de vencimiento en la web
 * (solo ese dato). Con pago fallido, pausa o caída no cambia nada: solo avisa.
 * Un cambio (clave, PIN, nombre de perfil) se guarda en el panel solo si el robot
 * confirma que se hizo en la plataforma, y se avisa a los clientes que lo usan.
 */
@Injectable()
export class GestionAutomaticaService implements OnModuleInit {
  /** Última vez que se le pidió un código al proveedor por cada cuenta. */
  private readonly consultasProveedor = new Map<string, number>();

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(LectorImap) private readonly lector: LectorImap,
    @Inject(ConectorCodigosService) private readonly conector: ConectorCodigosService,
    @Inject(CuentasService) private readonly cuentas: CuentasService,
    @Inject(SuscripcionesService) private readonly suscripciones: SuscripcionesService,
  ) {}

  /** «Gestión automática» apagada en Automatizaciones: NV ACCESS no recibe ni pide tareas. */
  private async apagada(): Promise<boolean> {
    const fila = await this.prisma.automatizacion.findUnique({
      where: { tipo: 'gestion_automatica' },
      select: { activa: true },
    });
    return fila ? !fila.activa : false;
  }

  private async exigirEncendida() {
    if (await this.apagada()) {
      throw new ErrorApp(
        409,
        'GESTION_APAGADA',
        'La Gestión automática está apagada. Enciéndela en Automatizaciones.',
      );
    }
  }

  /**
   * Las tareas que el robot del servidor (que ya no existe) dejó a medias quedan con
   * aviso. Las de una PC siguen: la PC no se reinició. Las en cola esperan a una PC.
   */
  async onModuleInit() {
    await this.prisma.tareaRobot
      .updateMany({
        where: { estado: { in: EN_CURSO }, robotPcId: null },
        data: {
          estado: 'error',
          mensaje: 'Se reinició el servidor antes de terminar. Vuelve a pedirlo.',
          terminadaEn: new Date(),
        },
      })
      .catch(() => undefined);
  }

  // ── Lista ──────────────────────────────────────────────────────────────────

  private publicaTarea(t: TareaConPc): TareaRobotPublica {
    return {
      id: t.id,
      tipo: t.tipo as TipoTareaRobot,
      estado: t.estado as EstadoTareaRobot,
      detalle: t.detalle,
      mensaje: t.mensaje,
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
    const [filas] = await Promise.all([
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
            select: {
              id: true,
              numero: true,
              nombre: true,
              pinCifrado: true,
              estado: true,
              suscripcion: { select: { cliente: { select: { nombre: true } } } },
            },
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
        nombreWeb: nombreEnPlataforma({ numero: p.numero, cliente: p.suscripcion?.cliente.nombre }),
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
      pcs: await this.listarPcs(),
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
    await this.exigirEncendida();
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
    await this.exigirEncendida();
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
    if (e.tipo === 'cambiar_clave')
      datos.clave = await this.claveParaCambio(cuentaId, plataforma, e.clave);
    if (e.tipo === 'poner_pin') datos.pin = e.pin;
    if (e.tipo === 'crear_perfil' && e.pin) datos.pin = e.pin;
    if ('nombre' in e) datos.nombre = e.nombre;
    if ('nombreWeb' in e && e.nombreWeb) datos.nombreWeb = e.nombreWeb;
    if (e.tipo === 'activar_tv')
      Object.assign(datos, { codigo: e.codigo, ...(e.cliente ? { cliente: e.cliente } : {}) });
    // La tarea nace con sus datos cifrados: si la cola ya está corriendo, no la toma a medias.
    const id = randomUUID();
    // Va al final: en Spotify, el corte del panel se hace aquí mismo.
    if (e.tipo === 'cortar_cliente')
      Object.assign(datos, await this.datosCorte(cuentaId, e, plataforma, id));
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
    return this.listar(plataforma);
  }

  /**
   * Cancela de una vez todas las tareas en cola de la plataforma (las que ninguna PC tomó).
   * Las que ya está haciendo una PC siguen; se cancelan una por una.
   */
  async cancelarCola(auth: ContextoAuth, plataforma: PlataformaRobot, cliente: InfoCliente) {
    const r = await this.prisma.tareaRobot.updateMany({
      where: { plataforma, estado: 'en_cola' },
      data: {
        estado: 'cancelada',
        mensaje: 'Cancelada antes de empezar.',
        terminadaEn: new Date(),
        datosCifrados: null,
      },
    });
    if (r.count > 0) {
      await this.auditoria.registrar({
        actorId: auth.usuario.id,
        accion: 'robot.cola_cancelada',
        entidad: 'tarea_robot',
        despues: { plataforma, canceladas: r.count },
        cliente,
      });
    }
    return { canceladas: r.count, lista: await this.listar(plataforma) };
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
    } else if (EN_CURSO.includes(t.estado as EstadoTareaRobot)) {
      // Quedó a medias sin PC (del robot del servidor, que ya no existe): se cierra.
      await this.prisma.tareaRobot.update({
        where: { id: t.id },
        data: {
          estado: 'cancelada',
          mensaje: 'Cancelada desde el panel.',
          terminadaEn: new Date(),
          datosCifrados: null,
        },
      });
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

  /** La cuenta y los datos de la tarea, descifrados (solo en memoria). */
  private async secretos(t: TareaRobot) {
    const cuenta = await this.prisma.cuentaServicio.findUnique({
      where: { id: t.cuentaId },
      select: {
        id: true,
        usuarioCifrado: true,
        claveCifrada: true,
        facturaEn: true,
        pais: true,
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
    const t = await this.prisma.tareaRobot.findUnique({
      where: { id: tareaId },
      select: { tipo: true, plataforma: true },
    });
    // Clave con enlace (Netflix): pudo quedar puesta en la web aunque el robot fallara después.
    // Se guarda (cifrada) para que el siguiente «Cambiar contraseña» use la misma.
    const guardarClave = !!t && e.motivo !== 'CANCELADA' && claveConEnlace(t.plataforma, t.tipo);
    // Corte con clave (Spotify, Apple TV): el panel ya cortó y guardó la clave; la web todavía no la tiene.
    const mensaje =
      t?.tipo === 'cortar_cliente' && corteConClave(t.plataforma)
        ? `${NOMBRE_PLATAFORMA_ROBOT[t.plataforma as PlataformaRobot]} aún no tiene la clave nueva (el cliente ya está cortado en NV Streaming y la clave quedó guardada). Pide otra vez «Cortar cliente» en ese cupo para reintentar con la misma. ${e.mensaje}`
        : guardarClave
          ? `La clave del panel no cambió. Pide otra vez «Cambiar contraseña» sin escribir clave: se usa la misma de este intento (por si ${NOMBRE_PLATAFORMA_ROBOT[t.plataforma as PlataformaRobot]} ya la aceptó). ${e.mensaje}`
          : e.mensaje;
    await this.prisma.tareaRobot.update({
      where: { id: tareaId },
      data: {
        estado: e.motivo === 'CANCELADA' ? 'cancelada' : 'error',
        mensaje: mensaje.slice(0, 300),
        diagnostico: (e.diagnostico ?? undefined) as Prisma.InputJsonValue | undefined,
        terminadaEn: new Date(),
        // La clave o el PIN pedidos ya no hacen falta (salvo la clave con enlace, para reintentar).
        ...(guardarClave ? {} : { datosCifrados: null }),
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
    // Cobrada por otra empresa (Movistar…) la web no muestra la fecha: si sigue activa
    // después del vencimiento del panel, se corre al mes siguiente (las veces que haga falta).
    const informe = t.tipo === 'revisar' ? r.lectura?.informe : undefined;
    const hoy = new Date().toISOString().slice(0, 10);
    const corrida =
      !aplicar &&
      !!informe?.facturadoPor &&
      r.lectura?.situacion === 'al_dia' &&
      !r.lectura.vencimiento &&
      !!cuenta.facturaEn &&
      dia(cuenta.facturaEn)! < hoy
        ? siguienteMes(cuenta.facturaEn!, hoy)
        : null;
    await this.prisma.$transaction(async (tx) => {
      if (corrida) {
        await tx.cuentaServicio.update({
          where: { id: cuenta.id },
          data: { facturaEn: new Date(`${corrida}T00:00:00.000Z`) },
        });
        await this.auditoria.registrar(
          {
            actorId: t.pedidaPorId,
            accion: 'cuenta.vencimiento_robot',
            entidad: 'cuenta_servicio',
            entidadId: cuenta.id,
            antes: { facturaEn: dia(cuenta.facturaEn) },
            despues: {
              facturaEn: corrida,
              plataforma: t.plataforma,
              motivo: `activa, la cobra ${informe!.facturadoPor}`,
            },
          },
          tx,
        );
      }
      if (informe) {
        // Lo que dice «Facturación y pagos»: método de pago, plan y país de la cuenta.
        const c = await tx.cuentaServicio.findUnique({
          where: { id: cuenta.id },
          select: { plan: true, pais: true, metodoPago: true },
        });
        const plan = tipoPlanWeb(informe.plan ?? r.lectura?.plan ?? null);
        const data: { metodoPago?: string; plan?: string; pais?: string } = {};
        if (informe.metodoPago && informe.metodoPago !== c?.metodoPago)
          data.metodoPago = informe.metodoPago.slice(0, 60);
        if (plan && plan !== c?.plan) data.plan = plan;
        if (informe.pais && informe.pais !== c?.pais) data.pais = informe.pais;
        if (c && Object.keys(data).length) {
          await tx.cuentaServicio.update({ where: { id: cuenta.id }, data });
          await this.auditoria.registrar(
            {
              actorId: t.pedidaPorId,
              accion: 'cuenta.facturacion_robot',
              entidad: 'cuenta_servicio',
              entidadId: cuenta.id,
              antes: { metodoPago: c.metodoPago, plan: c.plan, pais: c.pais },
              despues: { ...data, plataforma: t.plataforma },
            },
            tx,
          );
        }
      }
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
          fechaAplicada: aplicar || !!corrida,
          fechaAnterior: aplicar || corrida ? cuenta.facturaEn : null,
          diagnostico: (r.diagnostico ?? undefined) as Prisma.InputJsonValue | undefined,
          terminadaEn: new Date(),
          datosCifrados: null,
        },
      });
    });
  }

  /**
   * La clave nueva de «Cambiar contraseña». Con enlace (Netflix) la cuenta necesita su país
   * (NV ACCESS enciende la NVPN en ese país) y, si el último intento falló hace poco, se
   * reusa su clave: la plataforma pudo aceptarla antes de que el robot fallara.
   */
  private async claveParaCambio(
    cuentaId: string,
    plataforma: PlataformaRobot,
    escrita: string | undefined,
  ): Promise<string> {
    if (!claveConEnlace(plataforma, 'cambiar_clave'))
      return escrita ?? claveNueva((n) => randomInt(n));
    const c = await this.prisma.cuentaServicio.findUnique({
      where: { id: cuentaId },
      select: { pais: true, usuarioCifrado: true },
    });
    const correo = c ? this.cifrador.descifrar(c.usuarioCifrado, contextoUsuario(cuentaId)) : '';
    if (!paisDeCuenta(correo, c?.pais)) {
      throw new ErrorApp(
        409,
        'FALTA_PAIS',
        `No se sabe el país de la cuenta: su correo no termina en .co, .pe, .dk… antes de la @. Ponlo en Editar cuenta: NV ACCESS enciende la NVPN en ese país para entrar a ${NOMBRE_PLATAFORMA_ROBOT[plataforma]}.`,
      );
    }
    const antes = { cuentaId, plataforma, tipo: 'cambiar_clave', estado: 'error' as const };
    const previa = await this.prisma.tareaRobot.findFirst({
      where: {
        ...antes,
        datosCifrados: { not: null },
        terminadaEn: { gte: new Date(Date.now() - REUSO_CLAVE_MS) },
      },
      orderBy: { terminadaEn: 'desc' },
      select: { id: true, datosCifrados: true },
    });
    // La clave queda solo en la tarea nueva: las de antes se limpian.
    await this.prisma.tareaRobot.updateMany({
      where: { ...antes, datosCifrados: { not: null } },
      data: { datosCifrados: null },
    });
    if (!escrita && previa?.datosCifrados) {
      try {
        const d = JSON.parse(
          this.cifrador.descifrar(previa.datosCifrados, ctxDatos(previa.id)),
        ) as DatosTarea;
        if (d.clave) return d.clave;
      } catch {
        // Si no se puede leer, se inventa otra.
      }
    }
    return escrita ?? claveNueva((n) => randomInt(n));
  }

  // ── «Cambiar contraseña» desde Mis accesos (cliente) o Accesos de clientes (revendedor) ──

  /** La cuenta individual de una suscripción vigente del dueño, si su clave la cambia NV ACCESS. */
  private async cuentaParaCambio(suscripcionId: string, dueno: Prisma.SuscripcionWhereInput) {
    const s = await this.prisma.suscripcion.findFirst({
      where: { id: suscripcionId, ...dueno },
      select: {
        estado: true,
        perfilCuenta: {
          select: {
            cuenta: {
              select: {
                id: true,
                estado: true,
                modo: true,
                servicio: { select: { nombre: true } },
                _count: { select: { perfiles: true } },
              },
            },
          },
        },
      },
    });
    const cuenta = s?.perfilCuenta?.cuenta;
    if (!s || !cuenta) throw Errores.noEncontrado('El perfil');
    const plataforma = plataformaDeServicio(cuenta.servicio.nombre);
    if (
      !plataforma ||
      !claveConEnlace(plataforma, 'cambiar_clave') ||
      !esCuentaIndividual(cuenta.modo, cuenta._count.perfiles)
    ) {
      throw new ErrorApp(
        409,
        'SIN_CAMBIO_CLAVE',
        'Esta cuenta no tiene cambio de contraseña automático. Escríbenos por soporte.',
      );
    }
    return { estado: s.estado, cuenta, plataforma };
  }

  private estadoCambio(t: TareaRobot | null): EstadoCambioClave {
    return {
      estado: (t?.estado as EstadoTareaRobot | undefined) ?? null,
      mensaje: t?.mensaje ?? null,
      creadaEn: t ? t.creadoEn.toISOString() : null,
      terminadaEn: t?.terminadaEn ? t.terminadaEn.toISOString() : null,
    };
  }

  private ultimoCambio(cuentaId: string) {
    return this.prisma.tareaRobot.findFirst({
      where: { cuentaId, tipo: 'cambiar_clave' },
      orderBy: { creadoEn: 'desc' },
    });
  }

  /** Cómo va el último cambio de clave de esa cuenta. */
  async estadoCambioClave(
    suscripcionId: string,
    dueno: Prisma.SuscripcionWhereInput,
  ): Promise<EstadoCambioClave> {
    const { cuenta } = await this.cuentaParaCambio(suscripcionId, dueno);
    return this.estadoCambio(await this.ultimoCambio(cuenta.id));
  }

  /**
   * El cliente (o su revendedor) pide cambiar la clave de su cuenta individual de Netflix.
   * Lo hace NV ACCESS en la PC: NVPN del país de la cuenta, enlace de restablecer, clave
   * nueva. Al terminar, la clave nueva sale en sus datos. Si ya hay uno en curso, no se
   * pide otro.
   */
  async pedirCambioClave(
    auth: ContextoAuth,
    suscripcionId: string,
    dueno: Prisma.SuscripcionWhereInput,
    cliente: InfoCliente,
  ): Promise<EstadoCambioClave> {
    const { estado, cuenta, plataforma } = await this.cuentaParaCambio(suscripcionId, dueno);
    if (!VIGENTES_CAMBIO.includes(estado)) {
      throw new ErrorApp(409, 'PERFIL_NO_DISPONIBLE', 'Tu suscripción no está vigente.');
    }
    if (cuenta.estado !== 'activa') {
      throw new ErrorApp(409, 'CUENTA_EN_REVISION', 'Estamos revisando esta cuenta.');
    }
    if (await this.apagada()) {
      throw new ErrorApp(
        409,
        'GESTION_APAGADA',
        'El cambio automático de contraseña no está disponible ahora. Escríbenos por soporte.',
      );
    }
    const ultimo = await this.ultimoCambio(cuenta.id);
    if (ultimo && PENDIENTES.includes(ultimo.estado as EstadoTareaRobot)) {
      return this.estadoCambio(ultimo);
    }
    const hoy = await this.prisma.tareaRobot.count({
      where: {
        cuentaId: cuenta.id,
        tipo: 'cambiar_clave',
        creadoEn: { gte: new Date(Date.now() - 86_400_000) },
      },
    });
    if (hoy >= CAMBIOS_CLAVE_DIA) {
      throw new ErrorApp(
        429,
        'DEMASIADOS_CAMBIOS',
        `Esta cuenta ya tuvo ${CAMBIOS_CLAVE_DIA} cambios de contraseña hoy. Vuelve a intentarlo mañana o escríbenos.`,
      );
    }
    const pendientes = await this.prisma.tareaRobot.count({
      where: { cuentaId: cuenta.id, estado: { in: PENDIENTES } },
    });
    if (pendientes >= 10) {
      throw new ErrorApp(409, 'DEMASIADAS_TAREAS', 'Esa cuenta tiene muchos trabajos en espera.');
    }
    const datos: DatosTarea = {
      clave: await this.claveParaCambio(cuenta.id, plataforma, undefined),
    };
    const id = randomUUID();
    const t = await this.prisma.tareaRobot.create({
      data: {
        id,
        cuentaId: cuenta.id,
        plataforma,
        tipo: 'cambiar_clave',
        detalle:
          auth.usuario.rol === 'revendedor' ? 'Pedido por el revendedor' : 'Pedido por el cliente',
        perfilId: null,
        pedidaPorId: auth.usuario.id,
        datosCifrados: this.cifrador.cifrar(JSON.stringify(datos), ctxDatos(id)),
      },
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.tarea_pedida',
      entidad: 'cuenta_servicio',
      entidadId: cuenta.id,
      // Nunca la clave.
      despues: { plataforma, tipo: 'cambiar_clave', suscripcionId, desde: auth.usuario.rol },
      cliente,
    });
    return this.estadoCambio(t);
  }

  /**
   * «Ya la cambié yo»: el cliente o su revendedor marca a mano que la contraseña ya quedó
   * cambiada (la terminó en la ventana de NV Asistente o directo en la plataforma). Si escribe
   * la clave que dejó, el panel la guarda; si la deja vacía, se conserva la que ya tiene. Deja
   * el último «Cambiar contraseña» como hecho para que no siga en espera ni en error.
   */
  async marcarClaveCambiada(
    auth: ContextoAuth,
    suscripcionId: string,
    dueno: Prisma.SuscripcionWhereInput,
    cliente: InfoCliente,
    claveNueva?: string,
  ): Promise<EstadoCambioClave> {
    const { estado, cuenta, plataforma } = await this.cuentaParaCambio(suscripcionId, dueno);
    if (!VIGENTES_CAMBIO.includes(estado)) {
      throw new ErrorApp(409, 'PERFIL_NO_DISPONIBLE', 'Tu suscripción no está vigente.');
    }
    if (cuenta.estado !== 'activa') {
      throw new ErrorApp(409, 'CUENTA_EN_REVISION', 'Estamos revisando esta cuenta.');
    }
    const ultimo = await this.ultimoCambio(cuenta.id);
    const mensaje = 'La cambió a mano la persona desde el panel.';
    const t = await this.prisma.$transaction(async (tx) => {
      if (claveNueva) {
        await tx.cuentaServicio.update({
          where: { id: cuenta.id },
          data: { claveCifrada: this.cifrador.cifrar(claveNueva, contextoClave(cuenta.id)) },
        });
        // Los clientes de la cuenta reciben el aviso de la clave nueva.
        await encolarAvisoDatos(tx, cuenta.id, null, ['clave']);
        await this.auditoria.registrar(
          {
            actorId: auth.usuario.id,
            accion: 'cuenta.clave_cambiada_mano',
            entidad: 'cuenta_servicio',
            entidadId: cuenta.id,
            // Nunca la clave.
            despues: { plataforma, desde: auth.usuario.rol },
            cliente,
          },
          tx,
        );
      }
      let tarea: TareaRobot;
      if (ultimo && PENDIENTES.includes(ultimo.estado as EstadoTareaRobot)) {
        tarea = await tx.tareaRobot.update({
          where: { id: ultimo.id },
          data: { estado: 'lista', mensaje, terminadaEn: new Date(), datosCifrados: null },
        });
      } else {
        const id = randomUUID();
        tarea = await tx.tareaRobot.create({
          data: {
            id,
            cuentaId: cuenta.id,
            plataforma,
            tipo: 'cambiar_clave',
            detalle:
              auth.usuario.rol === 'revendedor'
                ? 'Marcada a mano por el revendedor'
                : 'Marcada a mano por el cliente',
            perfilId: null,
            pedidaPorId: auth.usuario.id,
            estado: 'lista',
            mensaje,
            terminadaEn: new Date(),
          },
        });
      }
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'robot.clave_marcada_mano',
          entidad: 'cuenta_servicio',
          entidadId: cuenta.id,
          despues: {
            plataforma,
            suscripcionId,
            guardoClave: !!claveNueva,
            desde: auth.usuario.rol,
          },
          cliente,
        },
        tx,
      );
      return tarea;
    });
    return this.estadoCambio(t);
  }

  // ── Robot en tu PC ─────────────────────────────────────────────────────────

  async listarPcs(): Promise<RobotPcPublico[]> {
    const filas = await this.prisma.robotPc.findMany({
      where: { revocadaEn: null },
      orderBy: { creadoEn: 'asc' },
    });
    const ahora = Date.now();
    return filas.map((f) => ({
      id: f.id,
      nombre: f.nombre,
      programa: esProgramaPc(f.programa),
      creadaEn: f.creadoEn.toISOString(),
      ultimaVezEn: iso(f.ultimaVezEn),
      conectada: !!f.ultimaVezEn && ahora - f.ultimaVezEn.getTime() < PC_CONECTADA_MS,
    }));
  }

  /** Vincula una PC. La llave se muestra una sola vez; se guarda solo su SHA-256. */
  async vincularPc(
    auth: ContextoAuth,
    nombre: string,
    programa: ProgramaPc,
    cliente: InfoCliente,
  ): Promise<PcVinculada> {
    const activas = await this.prisma.robotPc.count({ where: { revocadaEn: null } });
    if (activas >= 10) {
      throw new ErrorApp(409, 'DEMASIADAS_PCS', 'Ya hay 10 PCs vinculadas. Quita alguna primero.');
    }
    const llave = `nvpc_${randomBytes(32).toString('base64url')}`;
    const pc = await this.prisma.robotPc.create({
      data: { nombre, programa, llaveHash: hashLlave(llave), creadoPorId: auth.usuario.id },
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.pc_vinculada',
      entidad: 'robot_pc',
      entidadId: pc.id,
      despues: { nombre, programa },
      cliente,
    });
    return { id: pc.id, nombre: pc.nombre, programa, llave };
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
   * La PC pide trabajo: le toca la tarea más vieja en cola de las plataformas que sabe
   * hacer su programa. Se aparta con un solo UPDATE … RETURNING sobre la fila bloqueada
   * (FOR UPDATE SKIP LOCKED): dos PCs a la vez nunca reciben la misma tarea.
   * Si esta PC tenía una a medias que ya no está haciendo, es que se cerró: esa queda con aviso.
   *
   * `enCurso`: las tareas que la PC sigue haciendo (NV ACCESS hace hasta MAX_TAREAS_PC a la
   * vez, cada una en su ventana). Sin él (programas viejos), una sola a la vez. Nunca se dan
   * dos tareas de la misma cuenta al mismo tiempo: se pisarían la sesión, el PIN o el código.
   */
  async tomarPc(pc: RobotPc, enCurso?: string[]): Promise<TareaPc | null> {
    // Apagada: la PC no recibe nada (lo que esté en cola espera).
    if (await this.apagada()) return null;
    const siguen = new Set(enCurso ?? []);
    const abiertas = await this.prisma.tareaRobot.findMany({
      where: { robotPcId: pc.id, estado: { in: EN_CURSO } },
      select: { id: true, cuentaId: true },
    });
    const viejas = abiertas.filter((v) => !siguen.has(v.id));
    if (abiertas.length - viejas.length >= (enCurso ? MAX_TAREAS_PC : 1)) return null;
    for (const v of viejas) {
      await this.fallo(v.id, v.cuentaId, {
        motivo: 'NO_SE_PUDO',
        mensaje: 'Se cerró el programa en la PC antes de terminar. Vuelve a pedirlo.',
        diagnostico: null,
      });
    }
    const programa = esProgramaPc(pc.programa);
    const plataformas = [...plataformasDe(programa)];
    // NV Robot (el programa viejo) no sabe recuperar la clave ni pedir códigos.
    const tipos = [...(programa === 'nv_access' ? TIPOS_TAREA_ROBOT : TIPOS_NV_ROBOT)];
    for (let intento = 0; intento < 5; intento++) {
      // El candado hace que las PCs tomen de a una: así el «nunca dos de la misma cuenta»
      // también vale cuando varias piden en el mismo instante.
      const filas = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CANDADO_TOMAR})`;
        return tx.$queryRaw<{ id: string }[]>`
        UPDATE "tareas_robot" SET "estado" = 'trabajando', "mensaje" = NULL, "robot_pc_id" = ${pc.id}::uuid
        WHERE "id" = (
          SELECT "id" FROM "tareas_robot"
          WHERE "estado" = 'en_cola' AND "plataforma" = ANY(${plataformas}::text[])
            AND "tipo" = ANY(${tipos}::text[])
            AND "cuenta_id" NOT IN (
              SELECT "cuenta_id" FROM "tareas_robot"
              WHERE "estado" IN ('trabajando', 'esperando_ayuda')
            )
          ORDER BY "creado_en" ASC, "id" ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        RETURNING "id"`;
      });
      const id = filas[0]?.id;
      if (!id) return null;
      const sig = await this.prisma.tareaRobot.findUnique({ where: { id } });
      if (!sig) continue;
      const s = await this.secretos(sig);
      if (!s) {
        await this.fallo(sig.id, sig.cuentaId, {
          motivo: 'NO_SE_PUDO',
          mensaje: 'La cuenta ya no existe.',
          diagnostico: null,
        });
        continue;
      }
      const plataforma = sig.plataforma as PlataformaRobot;
      return {
        id: sig.id,
        plataforma,
        tipo: sig.tipo as TipoTareaRobot,
        correo: s.correo,
        clave: s.clave,
        sesion: s.sesion,
        datos: s.datos,
        pais: paisDeCuenta(s.correo, s.cuenta.pais),
        ...(claveConEnlace(plataforma, sig.tipo) ? { porEnlace: true } : {}),
        pines: await this.pines(s.cuenta.id),
        perfiles: await this.perfilesEsperados(s.cuenta.id),
        aprendido: await this.aprendido(plataforma),
      };
    }
    return null;
  }

  /** PIN guardados de los perfiles de la cuenta (para entrar a un perfil con PIN). */
  private async pines(cuentaId: string) {
    const perfiles = await this.prisma.perfilCuenta.findMany({
      where: { cuentaId, pinCifrado: { not: null } },
      select: {
        id: true,
        numero: true,
        nombre: true,
        pinCifrado: true,
      },
      orderBy: { numero: 'asc' },
    });
    const r: { nombre: string; pin: string; numero: number }[] = [];
    for (const p of perfiles) {
      try {
        r.push({
          nombre: p.nombre,
          numero: p.numero,
          pin: this.cifrador.descifrar(p.pinCifrado!, contextoPin(p.id)),
        });
      } catch {
        // Un PIN que no se puede leer no se manda.
      }
    }
    return r;
  }

  /**
   * Los perfiles que la cuenta debe tener en la plataforma, en orden: el nombre del
   * cliente asignado o «Perfil N», y su PIN del panel (null si no tiene). «Revisar» los
   * usa para corregir la web.
   */
  private async perfilesEsperados(cuentaId: string) {
    const perfiles = await this.prisma.perfilCuenta.findMany({
      where: { cuentaId },
      select: {
        id: true,
        numero: true,
        pinCifrado: true,
        suscripcion: { select: { cliente: { select: { nombre: true } } } },
      },
      orderBy: { numero: 'asc' },
    });
    return perfiles.map((p) => {
      let pin: string | null = null;
      try {
        pin = p.pinCifrado ? this.cifrador.descifrar(p.pinCifrado, contextoPin(p.id)) : null;
      } catch {
        pin = null;
      }
      return {
        numero: p.numero,
        nombre: nombreEnPlataforma({ numero: p.numero, cliente: p.suscripcion?.cliente.nombre }),
        pin,
      };
    });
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

  /**
   * El enlace «Restablecer contraseña» para un corte de Spotify o un cambio de clave de
   * Netflix: solo para esa tarea, solo correos de esa plataforma dirigidos al correo de la
   * cuenta y solo enlaces de crear contraseña.
   * (El lector de códigos nunca muestra enlaces de contraseña: este es el único camino.)
   */
  async enlacePc(pc: RobotPc, id: string, desde: Date): Promise<{ enlace: string | null }> {
    const t = await this.tareaDePc(pc, id);
    if (!t) return { enlace: null };
    const leer =
      t.tipo === 'cortar_cliente' && t.plataforma === 'spotify'
        ? enlaceRestablecerSpotify
        : t.plataforma === 'netflix' && claveConEnlace(t.plataforma, t.tipo)
          ? enlaceRestablecerNetflix
          : null;
    if (!leer) return { enlace: null };
    const cuenta = await this.prisma.cuentaServicio.findUnique({
      where: { id: t.cuentaId },
      select: { usuarioCifrado: true },
    });
    if (!cuenta) return { enlace: null };
    const correo = this.cifrador
      .descifrar(cuenta.usuarioCifrado, contextoUsuario(t.cuentaId))
      .trim()
      .toLowerCase();
    const buzones = await this.prisma.buzonCodigos.findMany({ where: { activo: true } });
    const hallados: { fecha: Date; enlace: string }[] = [];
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
          const enlace = leer(c.de, c.html, c.texto);
          if (enlace) hallados.push({ fecha: c.fecha, enlace });
        }
      }),
    );
    hallados.sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
    if (hallados[0]) return { enlace: hallados[0].enlace };
    // Cuentas del proveedor (Iker): el correo no llega a tus buzones; se pide a su panel
    // (botón «Link»), como mucho cada 30 s.
    if (t.plataforma !== 'netflix') return { enlace: null };
    const clave = `enlace:${t.cuentaId}`;
    if (Date.now() - (this.consultasProveedor.get(clave) ?? 0) < 30_000) return { enlace: null };
    this.consultasProveedor.set(clave, Date.now());
    return { enlace: await this.conector.enlaceParaRobot(t.cuentaId).catch(() => null) };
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
      if (fin.sesion)
        await this.guardarSesion(t.cuentaId, t.plataforma as PlataformaRobot, fin.sesion).catch(
          () => undefined,
        );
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
      // Con enlace, NV ACCESS puede usar la clave que sugiere la web (la manda en claveNueva).
      resultado.claveNueva =
        claveConEnlace(t.plataforma, tipo) && r.claveNueva ? r.claveNueva : s.datos.clave;
    }
    const corteSpotify = tipo === 'cortar_cliente' && corteConClave(t.plataforma);
    if (corteSpotify) {
      // El panel ya cortó al pedirlo y guardó la clave: aquí solo se confirma.
      resultado.mensaje = `${NOMBRE_PLATAFORMA_ROBOT[t.plataforma as PlataformaRobot]} ya tiene la contraseña nueva, la misma que guardó NV Streaming al cortar al cliente.`;
    }
    if (
      tipo === 'crear_perfil' ||
      tipo === 'editar_perfil' ||
      (tipo === 'cortar_cliente' && !corteSpotify)
    ) {
      resultado.nombrePanel = s.datos.nombre;
    }
    if (tipo === 'poner_pin' || (tipo === 'cortar_cliente' && !corteSpotify))
      resultado.pin = s.datos.pin;
    if (tipo === 'crear_perfil' && s.datos.pin) resultado.pin = s.datos.pin;
    if (tipo === 'quitar_pin') resultado.pin = null;
    // Disney+ y los demás con PIN: con la web ya lista (dispositivos fuera, PIN nuevo,
    // perfil renombrado), el panel corta al cliente con «Misma contraseña» y «Nuevo PIN».
    if (tipo === 'cortar_cliente' && !corteSpotify && s.datos.pin) {
      const porque = await this.cortarEnPanel(t, { nuevoPin: s.datos.pin });
      const base = (r.mensaje ?? '').trim();
      resultado.mensaje = (
        porque === null
          ? `${base} El cliente quedó cortado en NV Streaming (misma contraseña, PIN nuevo).`
          : porque.startsWith('El cupo ya no tenía cliente')
            ? base
            : `${base} No se pudo cortar en el panel: ${porque}`
      )
        .trim()
        .slice(0, 300);
    }
    await this.guardarSesion(t.cuentaId, t.plataforma as PlataformaRobot, fin.sesion);
    await this.terminar(t, s.cuenta, resultado);
    return { ok: true };
  }

  // ── NV Cuentas (NV ACCESS) ────────────────────────────────────────────────

  /**
   * NV ACCESS busca una cuenta del panel por su correo exacto (por la huella: no se
   * descifra ninguna otra). Devuelve lo mismo que ve el panel, nunca la clave ni los PIN.
   */
  async cuentaPc(pc: RobotPc, correo: string): Promise<CuentaPcPublica | null> {
    const f = await this.prisma.cuentaServicio.findFirst({
      where: { usuarioHuella: this.cuentas.huella(correo), estado: { not: 'retirada' } },
      select: {
        id: true,
        pista: true,
        estado: true,
        plan: true,
        facturaEn: true,
        servicio: { select: { nombre: true } },
        sesionRobot: { select: { cuentaId: true } },
        perfiles: {
          select: {
            id: true,
            numero: true,
            nombre: true,
            pinCifrado: true,
            estado: true,
            suscripcion: { select: { cliente: { select: { nombre: true } } } },
          },
          orderBy: { numero: 'asc' },
        },
        tareasRobot: {
          orderBy: { creadoEn: 'desc' },
          take: TAREAS_POR_CUENTA,
          include: { robotPc: { select: { nombre: true } } },
        },
      },
    });
    if (!f) return null;
    const r = await this.prisma.tareaRobot.findFirst({
      where: { cuentaId: f.id, tipo: 'revisar', estado: 'lista' },
      orderBy: { creadoEn: 'desc' },
    });
    const perfilesPanel = f.perfiles.map((p) => ({
      perfilId: p.id,
      numero: p.numero,
      nombre: p.nombre,
      nombreWeb: nombreEnPlataforma({ numero: p.numero, cliente: p.suscripcion?.cliente.nombre }),
      conPin: !!p.pinCifrado,
      estado: p.estado,
    }));
    const lectura = (r?.lectura as LecturaPlataforma | null) ?? null;
    const plataforma = plataformaDeServicio(f.servicio.nombre);
    return {
      cuentaId: f.id,
      pista: f.pista,
      servicio: f.servicio.nombre,
      plataforma:
        plataforma && plataformasDe(esProgramaPc(pc.programa)).includes(plataforma)
          ? plataforma
          : null,
      plan: f.plan,
      estadoCuenta: f.estado,
      facturaEn: dia(f.facturaEn),
      conSesion: !!f.sesionRobot,
      perfilesPanel,
      ultimaRevision: r ? this.publicaTarea(r) : null,
      comparacion: lectura?.perfiles ? compararPerfiles(perfilesPanel, lectura.perfiles) : null,
      tareas: f.tareasRobot.map((t) => this.publicaTarea(t)),
    };
  }

  /**
   * NV ACCESS: las cuentas de una plataforma (con dominio, solo las de ese correo), para
   * revisarlas todas desde la PC. Nunca el correo completo, la clave ni los PIN.
   */
  async listaPc(
    pc: RobotPc,
    plataforma: PlataformaRobot,
    dominio?: string,
  ): Promise<CuentaListaPc[]> {
    if (!plataformasDe(esProgramaPc(pc.programa)).includes(plataforma)) {
      throw new ErrorApp(
        409,
        'PLATAFORMA_SIN_ROBOT',
        `El robot todavía no sabe trabajar con ${NOMBRE_PLATAFORMA_ROBOT[plataforma]}.`,
      );
    }
    const filas = await this.prisma.cuentaServicio.findMany({
      where: {
        servicio: filtroServicio(plataforma),
        estado: { not: 'retirada' },
        // La pista guarda el dominio entero («ma•••@serviciosnat.com»).
        ...(dominio ? { pista: { endsWith: `@${dominio}`, mode: 'insensitive' as const } } : {}),
      },
      select: {
        id: true,
        pista: true,
        modo: true,
        estado: true,
        plan: true,
        facturaEn: true,
        servicio: { select: { nombre: true } },
        tareasRobot: {
          where: { tipo: 'revisar', estado: { in: PENDIENTES } },
          select: { id: true },
          take: 1,
        },
      },
      orderBy: [
        { modo: 'asc' },
        { facturaEn: { sort: 'asc', nulls: 'last' } },
        { creadoEn: 'asc' },
      ],
    });
    // El servicio debe ser de esta plataforma (no otro que comparta una palabra).
    const propias = filas.filter((f) => plataformaDeServicio(f.servicio.nombre) === plataforma);
    const ids = propias.map((f) => f.id);
    const revisiones = ids.length
      ? await this.prisma.tareaRobot.findMany({
          where: { cuentaId: { in: ids }, tipo: 'revisar', estado: 'lista' },
          orderBy: { creadoEn: 'desc' },
          distinct: ['cuentaId'],
          select: { cuentaId: true, lectura: true, terminadaEn: true, creadoEn: true },
        })
      : [];
    const ultima = new Map(revisiones.map((r) => [r.cuentaId, r]));
    return propias.map((f) => {
      const r = ultima.get(f.id);
      const lectura = (r?.lectura as LecturaPlataforma | null) ?? null;
      return {
        cuentaId: f.id,
        pista: f.pista,
        servicio: f.servicio.nombre,
        modo: f.modo,
        estadoCuenta: f.estado,
        plan: f.plan,
        facturaEn: dia(f.facturaEn),
        situacion: lectura?.situacion ?? null,
        revisadaEn: r ? iso(r.terminadaEn ?? r.creadoEn) : null,
        enCola: f.tareasRobot.length > 0,
        tareaId: f.tareasRobot[0]?.id ?? null,
      };
    });
  }

  /**
   * NV ACCESS cancela una tarea (en cola, o en curso: la PC lo ve y se detiene), o todas
   * las que esperan en la cola (de esas cuentas o de esa plataforma, si se dicen).
   */
  async cancelarPc(pc: RobotPc, e: CancelarPcEntrada): Promise<{ canceladas: number }> {
    if ('tareaId' in e) {
      const t = await this.prisma.tareaRobot.findUnique({ where: { id: e.tareaId } });
      if (!t) throw Errores.noEncontrado('La tarea');
      const enCola = t.estado === 'en_cola';
      if (!enCola && !EN_CURSO.includes(t.estado as EstadoTareaRobot)) return { canceladas: 0 };
      const r = await this.prisma.tareaRobot.updateMany({
        where: { id: t.id, estado: t.estado },
        data: {
          estado: 'cancelada',
          mensaje: enCola ? 'Cancelada antes de empezar.' : 'Cancelada desde NV ACCESS.',
          terminadaEn: new Date(),
          ...(enCola ? {} : { datosCifrados: null }),
        },
      });
      if (r.count) {
        await this.auditoria.registrar({
          actorId: null,
          accion: 'robot.tarea_cancelada',
          entidad: 'tarea_robot',
          entidadId: t.id,
          despues: { desde: `NV ACCESS («${pc.nombre}»)` },
        });
      }
      return { canceladas: r.count };
    }
    const r = await this.prisma.tareaRobot.updateMany({
      where: {
        estado: 'en_cola',
        ...(e.cuentaIds ? { cuentaId: { in: e.cuentaIds } } : {}),
        ...(e.plataforma ? { plataforma: e.plataforma } : {}),
      },
      data: {
        estado: 'cancelada',
        mensaje: 'Cancelada antes de empezar.',
        terminadaEn: new Date(),
      },
    });
    if (r.count) {
      await this.auditoria.registrar({
        actorId: null,
        accion: 'robot.tarea_cancelada',
        entidad: 'tarea_robot',
        despues: {
          canceladas: r.count,
          ...(e.plataforma ? { plataforma: e.plataforma } : {}),
          desde: `NV ACCESS («${pc.nombre}»)`,
        },
      });
    }
    return { canceladas: r.count };
  }

  /**
   * NV ACCESS pone a revisar varias cuentas. Las que ya tienen una revisión pendiente no se
   * repiten. La PC las toma una por una.
   */
  async revisarPc(
    pc: RobotPc,
    cuentaIds: string[],
  ): Promise<{ pedidas: number; yaEnCola: number }> {
    await this.exigirEncendida();
    const unicas = [...new Set(cuentaIds)];
    const filas = await this.prisma.cuentaServicio.findMany({
      where: { id: { in: unicas }, estado: { not: 'retirada' } },
      select: {
        id: true,
        servicio: { select: { nombre: true } },
        tareasRobot: {
          where: { tipo: 'revisar', estado: { in: PENDIENTES } },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (filas.length !== unicas.length) throw Errores.noEncontrado('Alguna de esas cuentas');
    const puede = plataformasDe(esProgramaPc(pc.programa));
    const nuevas: { cuentaId: string; plataforma: PlataformaRobot }[] = [];
    let yaEnCola = 0;
    for (const f of filas) {
      const plataforma = plataformaDeServicio(f.servicio.nombre);
      if (!plataforma || !puede.includes(plataforma)) {
        throw new ErrorApp(
          409,
          'PLATAFORMA_SIN_ROBOT',
          `El robot todavía no sabe trabajar con ${f.servicio.nombre}.`,
        );
      }
      if (f.tareasRobot.length) yaEnCola++;
      else nuevas.push({ cuentaId: f.id, plataforma });
    }
    if (nuevas.length) {
      await this.prisma.tareaRobot.createMany({
        data: nuevas.map((n) => ({
          id: randomUUID(),
          cuentaId: n.cuentaId,
          plataforma: n.plataforma,
          tipo: 'revisar',
          pedidaPorId: null,
        })),
      });
      await this.auditoria.registrar({
        actorId: null,
        accion: 'robot.revision_pedida',
        entidad: 'cuenta_servicio',
        despues: { cuentas: nuevas.length, desde: `NV ACCESS («${pc.nombre}»)` },
      });
    }
    return { pedidas: nuevas.length, yaEnCola };
  }

  /**
   * Datos para cortar a un cliente: el PIN nuevo (el pedido o uno al azar, distinto del
   * que tenía) y el nombre «Perfil N» con el número del perfil en el panel.
   */
  private async datosCorte(
    cuentaId: string,
    e: { perfilId: string; pin?: string },
    plataforma: PlataformaRobot,
    tareaId: string,
  ): Promise<{ pin: string; nombre: string } | { clave: string; claveAnterior?: string }> {
    if (corteConClave(plataforma))
      return this.datosCorteSpotify(cuentaId, e.perfilId, tareaId, plataforma);
    const p = await this.prisma.perfilCuenta.findFirst({
      where: { id: e.perfilId, cuentaId },
      select: {
        id: true,
        numero: true,
        pinCifrado: true,
        suscripcion: { select: { venceEn: true } },
      },
    });
    if (!p) throw Errores.noEncontrado('El perfil');
    // El robot corta por vencimiento: a un cliente al día no se le toca (desde Cobros, con motivo).
    if (
      p.suscripcion &&
      (!p.suscripcion.venceEn || p.suscripcion.venceEn >= inicioDiaCaracas(new Date(), 1))
    ) {
      throw new ErrorApp(
        409,
        'NO_VENCE',
        'Ese cliente todavía no vence. Si lo quieres cortar antes, hazlo desde Cobros con el motivo.',
      );
    }
    const viejo = p.pinCifrado ? this.cifrador.descifrar(p.pinCifrado, contextoPin(p.id)) : null;
    let pin = e.pin ?? '';
    // Prime Video usa PIN de 5 cifras; las demás, de 4.
    const largo = plataforma === 'prime' ? 5 : 4;
    const valido = new RegExp(`^\\d{${largo}}$`);
    while (!valido.test(pin) || pin === viejo)
      pin = String(randomInt(10 ** largo)).padStart(largo, '0');
    return { pin, nombre: `Perfil ${p.numero}` };
  }

  /**
   * Corte de Spotify (como pide Nathan): PRIMERO el panel corta al cliente con «Nueva
   * contraseña» (cupo libre, suscripción suspendida, la clave queda cifrada en la cuenta) y
   * DESPUÉS NV ACCESS pone esa misma clave en Spotify con el enlace de restablecer.
   * Así la clave nunca se pierde: si el robot falla, está en la cuenta y, al pedir otra vez
   * «Cortar cliente» en ese cupo, el robot vuelve a intentar con la misma.
   */
  private async datosCorteSpotify(
    cuentaId: string,
    perfilId: string,
    tareaId: string,
    plataforma: PlataformaRobot = 'spotify',
  ): Promise<{ clave: string; claveAnterior?: string }> {
    const p = await this.prisma.perfilCuenta.findFirst({
      where: { id: perfilId, cuentaId },
      select: {
        numero: true,
        usuarioMiembroCifrado: true,
        cuenta: { select: { modo: true, claveCifrada: true } },
        suscripcion: { select: { venceEn: true, estado: true } },
      },
    });
    if (!p) throw Errores.noEncontrado('El cupo');
    // Un miembro con su propio correo se corta cambiando SU clave, no la de esta cuenta.
    if (p.numero !== 1 && p.cuenta.modo !== 'completa' && p.usuarioMiembroCifrado) {
      throw new ErrorApp(
        409,
        'MIEMBRO_CON_CORREO',
        'Ese cupo es de un miembro con su propio correo. Por ahora el robot solo corta cupos que usan el correo de esta cuenta.',
      );
    }
    if (!p.suscripcion) {
      // ¿Reintento? El panel ya cortó y el robot no llegó a ponerla en Spotify.
      const ultimo = await this.prisma.tareaRobot.findFirst({
        where: { cuentaId, perfilId, plataforma, tipo: 'cortar_cliente' },
        orderBy: { creadoEn: 'desc' },
        select: { estado: true },
      });
      if (ultimo && (ultimo.estado === 'error' || ultimo.estado === 'cancelada')) {
        return {
          clave: this.cifrador.descifrar(p.cuenta.claveCifrada, contextoClave(cuentaId)),
        };
      }
      throw new ErrorApp(409, 'SIN_CLIENTE', 'Ese cupo no tiene ningún cliente para cortar.');
    }
    if (!p.suscripcion.venceEn || p.suscripcion.venceEn >= inicioDiaCaracas(new Date(), 1)) {
      throw new ErrorApp(
        409,
        'NO_VENCE',
        'Ese cliente todavía no vence. Si lo quieres cortar antes, hazlo desde Cobros con el motivo.',
      );
    }
    const clave = claveCorte((n) => randomInt(n));
    // Apple TV y ChatGPT entran a la web antes de cambiarla: si el código no llega, usan la
    // clave de antes (el panel guarda la nueva al cortar, antes de que el robot entre).
    const claveAnterior =
      plataforma === 'apple' || plataforma === 'chatgpt'
        ? this.cifrador.descifrar(p.cuenta.claveCifrada, contextoClave(cuentaId))
        : undefined;
    const porque = await this.cortarEnPanel(
      { id: tareaId, cuentaId, perfilId },
      { nuevaClave: clave },
    );
    if (porque) throw new ErrorApp(409, 'CORTE_PANEL', `No se pudo cortar en el panel: ${porque}`);
    return claveAnterior ? { clave, claveAnterior } : { clave };
  }

  /**
   * El corte del panel con «Nueva contraseña» (cupo libre, suscripción suspendida, la cuenta
   * guarda la clave y avisa a los demás). Devuelve null si se cortó, o por qué no.
   */
  private async cortarEnPanel(
    t: Pick<TareaRobot, 'id' | 'cuentaId' | 'perfilId'>,
    datos: { nuevaClave?: string; nuevoPin?: string },
  ): Promise<string | null> {
    const p = t.perfilId
      ? await this.prisma.perfilCuenta.findFirst({
          where: { id: t.perfilId, cuentaId: t.cuentaId },
          select: { suscripcion: { select: { id: true } } },
        })
      : null;
    if (!p?.suscripcion) return 'El cupo ya no tenía cliente en el panel.';
    // El robot actúa como el equipo (sin usuario): la auditoría queda sin actor.
    const auth = {
      usuario: { id: null, rol: 'admin' },
      sesion: null,
      pendiente: null,
    } as unknown as ContextoAuth;
    try {
      await this.suscripciones.cortar(auth, p.suscripcion.id, datos, {
        ip: null,
        agenteUsuario: 'NV ACCESS (robot)',
        idPeticion: t.id,
      });
      return null;
    } catch (err) {
      return err instanceof ErrorApp ? err.message : 'No se pudo cortar en el panel.';
    }
  }

  /**
   * «Unir al plan» (activar o reactivar en Spotify): el robot entra a la cuenta del cliente
   * con el correo y la clave de miembro de ese cupo y la une al plan de esta principal.
   */
  private async datosUnirPlan(
    cuentaId: string,
    perfilId: string,
    plataforma: PlataformaRobot,
  ): Promise<DatosTarea> {
    if (plataforma !== 'spotify') {
      throw new ErrorApp(409, 'SOLO_SPOTIFY', 'Unir al plan es solo para Spotify.');
    }
    const p = await this.prisma.perfilCuenta.findFirst({
      where: { id: perfilId, cuentaId },
      select: {
        id: true,
        numero: true,
        usuarioMiembroCifrado: true,
        claveMiembroCifrada: true,
        cuenta: { select: { modo: true } },
        suscripcion: { select: { cliente: { select: { nombre: true } } } },
      },
    });
    if (!p) throw Errores.noEncontrado('El cupo');
    if (p.numero === 1 || p.cuenta.modo === 'completa') {
      throw new ErrorApp(
        409,
        'NO_ES_MIEMBRO',
        'Ese cupo no es un miembro del plan: el cupo 1 es la cuenta principal.',
      );
    }
    if (!p.usuarioMiembroCifrado || !p.claveMiembroCifrada) {
      throw new ErrorApp(
        409,
        'SIN_DATOS_MIEMBRO',
        'Ese cupo no tiene guardados el correo y la contraseña de la cuenta Spotify del cliente. Ponlos en el cupo y vuelve a pedirlo.',
      );
    }
    const cliente = p.suscripcion?.cliente?.nombre?.trim();
    return {
      miembroCorreo: this.cifrador.descifrar(p.usuarioMiembroCifrado, contextoMiembro(p.id)).trim(),
      miembroClave: this.cifrador.descifrar(p.claveMiembroCifrada, contextoClaveMiembro(p.id)),
      ...(cliente ? { cliente: cliente.slice(0, 60) } : {}),
    };
  }

  /** NV ACCESS pide una tarea para una cuenta del panel. Queda en la cola como las del panel. */
  async pedirPc(pc: RobotPc, cuentaId: string, e: PedirTareaPcEntrada): Promise<TareaRobotPublica> {
    await this.exigirEncendida();
    const c = await this.prisma.cuentaServicio.findFirst({
      where: { id: cuentaId, estado: { not: 'retirada' } },
      select: { id: true, servicio: { select: { nombre: true } } },
    });
    if (!c) throw Errores.noEncontrado('La cuenta');
    const plataforma = plataformaDeServicio(c.servicio.nombre);
    if (!plataforma || !plataformasDe(esProgramaPc(pc.programa)).includes(plataforma)) {
      throw new ErrorApp(
        409,
        'PLATAFORMA_SIN_ROBOT',
        `El robot todavía no sabe trabajar con ${c.servicio.nombre}.`,
      );
    }
    const perfilId = 'perfilId' in e && e.perfilId ? e.perfilId : null;
    let pinPanel: string | null = null;
    if (perfilId) {
      const p = await this.prisma.perfilCuenta.findFirst({
        where: { id: perfilId, cuentaId },
        select: { id: true, pinCifrado: true },
      });
      if (!p) throw Errores.noEncontrado('El perfil');
      if (p.pinCifrado) pinPanel = this.cifrador.descifrar(p.pinCifrado, contextoPin(p.id));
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
    if (e.tipo === 'cambiar_clave')
      datos.clave = await this.claveParaCambio(cuentaId, plataforma, e.clave);
    if (e.tipo === 'poner_pin') {
      const pin = 'pin' in e && e.pin ? e.pin : pinPanel;
      if (!pin) {
        throw new ErrorApp(
          400,
          'FALTA_PIN',
          'Ese perfil no tiene PIN guardado en el panel. Escribe el PIN nuevo.',
        );
      }
      datos.pin = pin;
    }
    // Si falta en la web un perfil del panel, se crea con su PIN del panel.
    if (e.tipo === 'crear_perfil' && (e.pin || pinPanel)) datos.pin = e.pin ?? pinPanel!;
    if ('nombre' in e) datos.nombre = e.nombre;
    if ('nombreWeb' in e && e.nombreWeb) datos.nombreWeb = e.nombreWeb;
    if (e.tipo === 'activar_tv')
      Object.assign(datos, { codigo: e.codigo, ...(e.cliente ? { cliente: e.cliente } : {}) });
    if (e.tipo === 'unir_plan')
      Object.assign(datos, await this.datosUnirPlan(cuentaId, e.perfilId, plataforma));
    const id = randomUUID();
    // Va al final: en Spotify, el corte del panel se hace aquí mismo.
    if (e.tipo === 'cortar_cliente')
      Object.assign(datos, await this.datosCorte(cuentaId, e, plataforma, id));
    const t = await this.prisma.tareaRobot.create({
      data: {
        id,
        cuentaId,
        plataforma,
        tipo: e.tipo,
        detalle: detalleDe(e),
        perfilId,
        pedidaPorId: null,
        datosCifrados: Object.keys(datos).length
          ? this.cifrador.cifrar(JSON.stringify(datos), ctxDatos(id))
          : null,
      },
    });
    await this.auditoria.registrar({
      actorId: null,
      accion: 'robot.tarea_pedida',
      entidad: 'cuenta_servicio',
      entidadId: cuentaId,
      // Nunca la clave ni el PIN.
      despues: { plataforma, tipo: e.tipo, perfilId, desde: `NV ACCESS («${pc.nombre}»)` },
    });
    return this.publicaTarea(t);
  }

  /**
   * NV ACCESS pone la fecha de renovación de una cuenta (la que vio el robot en la web o
   * la que escribe la persona). Queda en la auditoría con la fecha anterior.
   */
  async fechaPc(
    pc: RobotPc,
    cuentaId: string,
    fecha: string,
  ): Promise<{ facturaEn: string | null }> {
    const c = await this.prisma.cuentaServicio.findFirst({
      where: { id: cuentaId, estado: { not: 'retirada' } },
      select: { id: true, facturaEn: true },
    });
    if (!c) throw Errores.noEncontrado('La cuenta');
    const nueva = new Date(`${fecha}T00:00:00.000Z`);
    if (Number.isNaN(nueva.getTime()) || dia(nueva) !== fecha) {
      throw new ErrorApp(400, 'FECHA_INVALIDA', 'Esa fecha no existe.');
    }
    if (dia(c.facturaEn) === fecha) return { facturaEn: fecha };
    await this.prisma.$transaction(async (tx) => {
      await tx.cuentaServicio.update({ where: { id: c.id }, data: { facturaEn: nueva } });
      await this.auditoria.registrar(
        {
          actorId: null,
          accion: 'cuenta.vencimiento_nv_access',
          entidad: 'cuenta_servicio',
          entidadId: c.id,
          antes: { facturaEn: dia(c.facturaEn) },
          despues: { facturaEn: fecha, desde: `NV ACCESS («${pc.nombre}»)` },
        },
        tx,
      );
    });
    return { facturaEn: fecha };
  }

  /** Cómo va una tarea (para que NV ACCESS muestre el avance). Sin claves ni PIN. */
  async verTareaPc(_pc: RobotPc, id: string): Promise<TareaRobotPublica> {
    const t = await this.prisma.tareaRobot.findUnique({
      where: { id },
      include: { robotPc: { select: { nombre: true } } },
    });
    if (!t) throw Errores.noEncontrado('La tarea');
    return this.publicaTarea(t);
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

/** «Disney+ Premium (mensual)» → «Premium» (lo que se guarda como plan de la cuenta). */
export function tipoPlanWeb(plan: string | null): string | null {
  if (!plan) return null;
  if (/premium/i.test(plan)) return 'Premium';
  if (/est[aá]ndar|standard/i.test(plan))
    return /anuncio|ads/i.test(plan) ? 'Estándar con anuncios' : 'Estándar';
  if (/b[aá]sico|basic/i.test(plan)) return 'Básico';
  return null;
}

/** La fecha `desde` corrida de mes en mes hasta llegar a `hoy` o pasarla (AAAA-MM-DD). */
export function siguienteMes(desde: Date, hoy: string): string {
  const dia = desde.getUTCDate();
  let a = desde.getUTCFullYear();
  let m = desde.getUTCMonth();
  let f = '';
  for (let i = 0; i < 36; i++) {
    m++;
    if (m > 11) {
      m = 0;
      a++;
    }
    const ultimo = new Date(Date.UTC(a, m + 1, 0)).getUTCDate();
    f = new Date(Date.UTC(a, m, Math.min(dia, ultimo))).toISOString().slice(0, 10);
    if (f >= hoy) break;
  }
  return f;
}

/** El enlace de un correo de Spotify para crear la contraseña nueva, o null. */
export function enlaceRestablecerSpotify(
  de: string | null | undefined,
  html: string | null | undefined,
  texto: string | null | undefined,
): string | null {
  if (!/spotify/i.test(de ?? '')) return null;
  const enlaces = enlacesDe(html ?? null, texto ?? '');
  return (
    enlaces.find((u) =>
      /^https:\/\/accounts\.spotify\.com\/(?:[a-z0-9-]+\/)?password-reset\/complete\b/i.test(u),
    ) ?? null
  );
}

/** País de 2 letras (el que pone «Revisar» o Editar cuenta). */
function paisValido(p: string | null | undefined): boolean {
  return !!p && /^[A-Za-z]{2}$/.test(p);
}

/**
 * El enlace de un correo de Netflix para crear la contraseña nueva, o null. Netflix lo manda
 * como https://www.netflix.com/password?g=… (a veces con idioma: /ve-es/password?g=…).
 */
export function enlaceRestablecerNetflix(
  de: string | null | undefined,
  html: string | null | undefined,
  texto: string | null | undefined,
): string | null {
  if (!/netflix/i.test(de ?? '')) return null;
  const enlaces = enlacesDe(html ?? null, texto ?? '');
  return enlaces.find((u) => esEnlaceClaveNetflix(u)) ?? null;
}

/** País para la NVPN: el del final del correo («….co@outlook.com») o el guardado en la cuenta. */
export function paisDeCuenta(correo: string, pais: string | null | undefined): string | null {
  return paisDeCorreo(correo) ?? (paisValido(pais) ? pais!.toUpperCase() : null);
}
