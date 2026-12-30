import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient, RobotPc } from '@nv/db';
import type { PcVinculada, ProgramaPc, RobotPcPublico } from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { EN_CURSO, esProgramaPc } from './robot-comun.js';

/** Una PC cuenta como conectada si preguntó por tareas hace menos de esto. */
const PC_CONECTADA_MS = 2 * 60_000;

const hashLlave = (llave: string) => createHash('sha256').update(llave, 'utf8').digest('hex');

/**
 * Las PC vinculadas (NV ACCESS o NV Robot): se dan de alta con una llave que solo
 * se guarda como huella, se quitan y se comprueba qué tarea tiene cada una. Aquí
 * vive también el interruptor de «Gestión automática».
 */
@Injectable()
export class PcsRobotService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
  ) {}

  /** «Gestión automática» apagada en Automatizaciones: NV ACCESS no recibe ni pide tareas. */
  async apagada(): Promise<boolean> {
    const fila = await this.prisma.automatizacion.findUnique({
      where: { tipo: 'gestion_automatica' },
      select: { activa: true },
    });
    return fila ? !fila.activa : false;
  }

  async exigirEncendida() {
    if (await this.apagada()) {
      throw new ErrorApp(
        409,
        'GESTION_APAGADA',
        'La Gestión automática está apagada. Enciéndela en Automatizaciones.',
      );
    }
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

  /** La tarea que esta PC está haciendo (o null si ya no le toca: cancelada o terminada). */
  async tareaDePc(pc: RobotPc, id: string) {
    return this.prisma.tareaRobot.findFirst({
      where: { id, robotPcId: pc.id, estado: { in: EN_CURSO } },
    });
  }
}
