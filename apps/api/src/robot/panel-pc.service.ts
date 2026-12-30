import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient, RobotPc } from '@nv/db';
import {
  type CancelarPcEntrada,
  type CuentaListaPc,
  type CuentaPcPublica,
  type EstadoTareaRobot,
  type LecturaPlataforma,
  NOMBRE_PLATAFORMA_ROBOT,
  type PedirTareaPcEntrada,
  type PlataformaRobot,
  type TareaRobotPublica,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { contextoPin, dia } from '../cuentas/cuentas-comun.js';
import { CuentasService } from '../cuentas/cuentas.service.js';
import { compararPerfiles, nombreEnPlataforma } from './leer-plataformas.js';
import type { DatosTarea } from './hacer-tarea.js';
import {
  ctxDatos,
  PENDIENTES,
  EN_CURSO,
  esProgramaPc,
  plataformasDe,
  TAREAS_POR_CUENTA,
  filtroServicio,
  plataformaDeServicio,
  detalleDe,
  tareaPublica,
} from './robot-comun.js';
import { PcsRobotService } from './pcs-robot.service.js';
import { CambioClaveService } from './cambio-clave.service.js';
import { DespachoPlataformasService } from './despacho-plataformas.service.js';

/** El panel visto desde NV ACCESS: buscar cuentas, listarlas y pedir o cancelar tareas. */
@Injectable()
export class PanelPcService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(CuentasService) private readonly cuentas: CuentasService,
    @Inject(PcsRobotService) private readonly pcsRobot: PcsRobotService,
    @Inject(CambioClaveService) private readonly cambioClave: CambioClaveService,
    @Inject(DespachoPlataformasService) private readonly despacho: DespachoPlataformasService,
  ) {}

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
      ultimaRevision: r ? tareaPublica(r) : null,
      comparacion: lectura?.perfiles ? compararPerfiles(perfilesPanel, lectura.perfiles) : null,
      tareas: f.tareasRobot.map((t) => tareaPublica(t)),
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
    await this.pcsRobot.exigirEncendida();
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

  /** NV ACCESS pide una tarea para una cuenta del panel. Queda en la cola como las del panel. */
  async pedirPc(pc: RobotPc, cuentaId: string, e: PedirTareaPcEntrada): Promise<TareaRobotPublica> {
    await this.pcsRobot.exigirEncendida();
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
      datos.clave = await this.cambioClave.claveParaCambio(cuentaId, plataforma, e.clave);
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
      Object.assign(datos, await this.despacho.datosUnirPlan(cuentaId, e.perfilId, plataforma));
    const id = randomUUID();
    // Va al final: en Spotify, el corte del panel se hace aquí mismo.
    if (e.tipo === 'cortar_cliente')
      Object.assign(datos, await this.despacho.datosCorte(cuentaId, e, plataforma, id));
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
    return tareaPublica(t);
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
    return tareaPublica(t);
  }
}
