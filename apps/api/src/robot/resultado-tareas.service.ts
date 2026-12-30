import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient, RobotPc, TareaRobot } from '@nv/db';
import {
  type DiagnosticoRobot,
  type FinTareaPc,
  type LecturaPlataforma,
  NOMBRE_PLATAFORMA_ROBOT,
  type PlataformaRobot,
  type TipoTareaRobot,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { Cifrador } from '../comun/cripto.js';
import { PRISMA } from '../comun/tokens.js';
import { encolarAvisoDatos } from '../cuentas/aviso-datos.js';
import { contextoClave, contextoPin, contextoUsuario, dia } from '../cuentas/cuentas-comun.js';
import { fechaAplicable } from './leer-plataformas.js';
import type { DatosTarea, Resultado } from './hacer-tarea.js';
import {
  ctxDatos,
  corteConClave,
  claveConEnlace,
  tipoPlanWeb,
  siguienteMes,
} from './robot-comun.js';
import { PcsRobotService } from './pcs-robot.service.js';
import { DespachoPlataformasService } from './despacho-plataformas.service.js';

const ctxSesion = (cuentaId: string) => `robot:${cuentaId}:sesion`;

/**
 * Cierre de las tareas: guarda la sesión, anota el error o aplica en el panel lo
 * que la PC confirmó en la plataforma (fecha, clave, PIN, perfiles) y avisa.
 */
@Injectable()
export class ResultadoTareasService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(PcsRobotService) private readonly pcsRobot: PcsRobotService,
    @Inject(DespachoPlataformasService) private readonly despacho: DespachoPlataformasService,
  ) {}

  /** La cuenta y los datos de la tarea, descifrados (solo en memoria). */
  async secretos(t: TareaRobot) {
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
  async fallo(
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
   * La PC terminó. Lo que se guarda en el panel (clave nueva, PIN, nombre) sale de lo que
   * pidió el equipo, no de lo que diga la PC: de ella solo cuenta que salió bien y lo leído.
   */
  async finPc(pc: RobotPc, id: string, fin: FinTareaPc): Promise<{ ok: boolean }> {
    const t = await this.pcsRobot.tareaDePc(pc, id);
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
      const porque = await this.despacho.cortarEnPanel(t, { nuevoPin: s.datos.pin });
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
}
