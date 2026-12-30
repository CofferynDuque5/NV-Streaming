import { randomInt, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient, TareaRobot } from '@nv/db';
import {
  type EstadoTareaRobot,
  type EstadoCambioClave,
  esCuentaIndividual,
  NOMBRE_PLATAFORMA_ROBOT,
  type PlataformaRobot,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import { encolarAvisoDatos } from '../cuentas/aviso-datos.js';
import { contextoClave, contextoUsuario } from '../cuentas/cuentas-comun.js';
import { claveNueva } from './leer-plataformas.js';
import type { DatosTarea } from './hacer-tarea.js';
import {
  ctxDatos,
  PENDIENTES,
  claveConEnlace,
  plataformaDeServicio,
  paisDeCuenta,
} from './robot-comun.js';
import { PcsRobotService } from './pcs-robot.service.js';

/** Suscripciones con las que el cliente puede pedir el cambio de clave. */
const VIGENTES_CAMBIO: readonly string[] = ['activa', 'en_gracia'];

/** Cambios de clave que se pueden pedir al día en una misma cuenta (sumando a todos). */
const CAMBIOS_CLAVE_DIA = 10;

/** Cuánto se guarda la clave de un cambio con enlace que falló, para reintentar con la misma. */
const REUSO_CLAVE_MS = 48 * 60 * 60 * 1000;

/** «Cambiar contraseña» que pide el cliente o el revendedor, y la clave nueva que se usa. */
@Injectable()
export class CambioClaveService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(PcsRobotService) private readonly pcsRobot: PcsRobotService,
  ) {}

  /**
   * La clave nueva de «Cambiar contraseña». Con enlace (Netflix) la cuenta necesita su país
   * (NV ACCESS enciende la NVPN en ese país) y, si el último intento falló hace poco, se
   * reusa su clave: la plataforma pudo aceptarla antes de que el robot fallara.
   */
  async claveParaCambio(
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
    if (await this.pcsRobot.apagada()) {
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
}
