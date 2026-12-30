import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { PrismaClient } from '@nv/db';
import {
  type CuentaRobotPublica,
  type EstadoTareaRobot,
  type LecturaPlataforma,
  type ListaRobotPublica,
  NOMBRE_PLATAFORMA_ROBOT,
  type PedirTareaRobotEntrada,
  type PlataformaRobot,
  type RevisarPlataformaEntrada,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import { dia } from '../cuentas/cuentas-comun.js';
import { compararPerfiles, nombreEnPlataforma } from './leer-plataformas.js';
import type { DatosTarea } from './hacer-tarea.js';
import {
  ctxDatos,
  PENDIENTES,
  EN_CURSO,
  TAREAS_POR_CUENTA,
  filtroServicio,
  detalleDe,
  tareaPublica,
} from './robot-comun.js';
import { PcsRobotService } from './pcs-robot.service.js';
import { CambioClaveService } from './cambio-clave.service.js';
import { DespachoPlataformasService } from './despacho-plataformas.service.js';

@Injectable()
export class GestionAutomaticaService implements OnModuleInit {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(PcsRobotService) private readonly pcsRobot: PcsRobotService,
    @Inject(CambioClaveService) private readonly cambioClave: CambioClaveService,
    @Inject(DespachoPlataformasService) private readonly despacho: DespachoPlataformasService,
  ) {}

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
        ultimaRevision: r ? tareaPublica(r) : null,
        comparacion: lectura?.perfiles ? compararPerfiles(perfilesPanel, lectura.perfiles) : null,
        tareas: f.tareasRobot.map((t) => tareaPublica(t)),
      };
    });
    return {
      plataforma,
      pcs: await this.pcsRobot.listarPcs(),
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
    await this.pcsRobot.exigirEncendida();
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
    await this.pcsRobot.exigirEncendida();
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
      datos.clave = await this.cambioClave.claveParaCambio(cuentaId, plataforma, e.clave);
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
      Object.assign(datos, await this.despacho.datosCorte(cuentaId, e, plataforma, id));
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
}
