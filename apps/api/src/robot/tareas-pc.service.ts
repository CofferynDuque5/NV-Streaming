import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient, RobotPc } from '@nv/db';
import {
  type PlataformaRobot,
  type TareaPc,
  MAX_TAREAS_PC,
  TIPOS_NV_ROBOT,
  TIPOS_TAREA_ROBOT,
  type TipoTareaRobot,
} from '@nv/shared';
import { contextoClaveBuzon, contextoUsuarioBuzon } from '../codigos/codigos.service.js';
import { ConectorCodigosService } from '../codigos/conector.service.js';
import { textoDeHtml } from '../codigos/extraer.js';
import { LectorImap } from '../codigos/lector-imap.js';
import { Cifrador } from '../comun/cripto.js';
import { PRISMA } from '../comun/tokens.js';
import { contextoPin, contextoUsuario } from '../cuentas/cuentas-comun.js';
import { codigoDelCorreo, nombreEnPlataforma, esCorreoCodigo } from './leer-plataformas.js';
import {
  EN_CURSO,
  esProgramaPc,
  plataformasDe,
  claveConEnlace,
  enlaceRestablecerSpotify,
  enlaceRestablecerNetflix,
  paisDeCuenta,
} from './robot-comun.js';
import { PcsRobotService } from './pcs-robot.service.js';
import { ResultadoTareasService } from './resultado-tareas.service.js';

/** Candado de Postgres para repartir tareas de a una (número fijo cualquiera). */
const CANDADO_TOMAR = 7_313_001;

/**
 * Lo que una PC hace mientras trabaja una tarea: tomarla, avisar que sigue, pedir
 * ayuda, el código o el enlace que llegó al correo, y guardar lo que aprendió.
 */
@Injectable()
export class TareasPcService {
  /** Última vez que se le pidió un código al proveedor por cada cuenta. */
  private readonly consultasProveedor = new Map<string, number>();

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(LectorImap) private readonly lector: LectorImap,
    @Inject(ConectorCodigosService) private readonly conector: ConectorCodigosService,
    @Inject(PcsRobotService) private readonly pcsRobot: PcsRobotService,
    @Inject(ResultadoTareasService) private readonly resultados: ResultadoTareasService,
  ) {}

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
    if (await this.pcsRobot.apagada()) return null;
    const siguen = new Set(enCurso ?? []);
    const abiertas = await this.prisma.tareaRobot.findMany({
      where: { robotPcId: pc.id, estado: { in: EN_CURSO } },
      select: { id: true, cuentaId: true },
    });
    const viejas = abiertas.filter((v) => !siguen.has(v.id));
    if (abiertas.length - viejas.length >= (enCurso ? MAX_TAREAS_PC : 1)) return null;
    for (const v of viejas) {
      await this.resultados.fallo(v.id, v.cuentaId, {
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
      const s = await this.resultados.secretos(sig);
      if (!s) {
        await this.resultados.fallo(sig.id, sig.cuentaId, {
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

  async estadoPc(pc: RobotPc, id: string): Promise<{ sigue: boolean }> {
    return { sigue: !!(await this.pcsRobot.tareaDePc(pc, id)) };
  }

  /** La PC espera a que la persona resuelva algo en su Chrome. */
  async ayudaPc(pc: RobotPc, id: string, mensaje: string, espera: boolean) {
    const t = await this.pcsRobot.tareaDePc(pc, id);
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
    const t = await this.pcsRobot.tareaDePc(pc, id);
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
    const t = await this.pcsRobot.tareaDePc(pc, id);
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
    const t = await this.pcsRobot.tareaDePc(pc, id);
    if (t) await this.aprender(t.plataforma as PlataformaRobot, paso, texto);
    return { ok: !!t };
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
