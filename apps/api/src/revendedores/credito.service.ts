import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { CreditoRevendedor, PrismaClient } from '@nv/db';
import {
  type AceptarCreditoEntrada,
  type BloqueoCreditoEntrada,
  type CreditoRevendedorPublico,
  formatearMonto,
  horaTexto,
  VERSION_TERMINOS_CREDITO,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { NotificacionesService } from '../avisos/notificaciones.service.js';
import {
  type ConfigAutomatizacion,
  ConfigAutomatizacionesService,
} from '../automatizaciones/configuracion.service.js';
import { EjecutorAutomatizacionesService } from '../automatizaciones/ejecutor.service.js';
import { DIA_MS, fechaCaracas, fechaLarga, inicioDiaCaracas } from '../automatizaciones/horario.js';
import {
  equipoConPermiso,
  mensajeError,
  plural,
  Recuento,
  type ResultadoTarea,
} from '../automatizaciones/recuento.js';
import { encolarTrabajo } from '../automatizaciones/trabajos.js';
import { TrabajosService } from '../automatizaciones/trabajos.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { CorreoService } from '../correo/correo.service.js';
import { Plantillas } from '../correo/plantillas.js';
import { asignarAutomatico } from '../cuentas/stock-cuentas.js';
import { CERO } from '../dinero/dinero.js';
import { infoSistema } from '../suscripciones/actor-sistema.js';
import { CorteAutomaticoService } from '../suscripciones/corte-automatico.service.js';
import { SuscripcionesService } from '../suscripciones/suscripciones.service.js';
import {
  creditoSinSaldar,
  deudaDe,
  pagarCredito,
  TRABAJO_CREDITO_SALDADO,
  venceCredito,
} from './credito.js';
import { bloquearRevendedor, exigirOperativo, revendedorPropio } from './libro-mayor.js';

const AGENTE = 'Corte por crédito sin pagar';
/** Lo ve el cliente final: no se le cuenta la deuda de su vendedor. */
export const MOTIVO_CORTE_CREDITO = 'consulta a tu vendedor';
const MOTIVO_BLOQUEO = 'no pagaste a tiempo tu último crédito';

/** Línea de crédito de los revendedores: aceptar, consultar, avisar, cortar y reactivar. */
@Injectable()
export class CreditoService implements OnModuleInit {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(ConfigAutomatizacionesService) private readonly config: ConfigAutomatizacionesService,
    @Inject(EjecutorAutomatizacionesService)
    private readonly ejecutor: EjecutorAutomatizacionesService,
    @Inject(TrabajosService) private readonly trabajos: TrabajosService,
    @Inject(NotificacionesService) private readonly avisos: NotificacionesService,
    @Inject(CorreoService) private readonly correo: CorreoService,
    @Inject(CorteAutomaticoService) private readonly cortes: CorteAutomaticoService,
    @Inject(SuscripcionesService) private readonly suscripciones: SuscripcionesService,
  ) {}

  onModuleInit(): void {
    this.ejecutor.registrarTarea('aviso_credito_revendedor', (c, ahora) =>
      this.avisarPorVencer(c as ConfigAutomatizacion<'aviso_credito_revendedor'>, ahora),
    );
    this.ejecutor.registrarTarea('corte_credito_revendedor', (_c, ahora) =>
      this.cortarVencidos(ahora),
    );
    this.trabajos.registrar(TRABAJO_CREDITO_SALDADO, async (carga) => {
      await this.reactivar(String(carga['creditoId']));
    });
  }

  // ── Revendedor y equipo ────────────────────────────────────────────────────

  async mio(auth: ContextoAuth, ahora = new Date()): Promise<CreditoRevendedorPublico> {
    return this.ver((await revendedorPropio(auth, this.prisma)).id, ahora);
  }

  async ver(revendedorId: string, ahora = new Date()): Promise<CreditoRevendedorPublico> {
    const [r, linea, c] = await Promise.all([
      this.prisma.revendedor.findUnique({ where: { id: revendedorId }, include: { nivel: true } }),
      this.config.leer('corte_credito_revendedor'),
      this.prisma.creditoRevendedor.findFirst({
        where: { revendedorId, estado: { not: 'pagado' } },
      }),
    ]);
    if (!r) throw Errores.noEncontrado('El revendedor');
    const ofrecida = linea.activa && r.estado === 'aprobado' && !!r.nivel?.creditoUsd.gt(0);
    // Con un crédito aceptado mandan sus condiciones, no las de ahora.
    const limite = c?.limiteUsd ?? r.nivel?.creditoUsd ?? CERO;
    const dias = c?.dias ?? r.nivel?.creditoDias ?? 0;
    const hora = c?.horaCorte ?? linea.parametros.hora;
    const deuda = c ? deudaDe(c) : CERO;
    const vencido = c?.estado === 'cortado' || (deuda.gt(0) && !!c?.venceEn && c.venceEn <= ahora);
    const situacion = vencido
      ? 'vencida'
      : r.creditoBloqueado
        ? 'bloqueada'
        : c
          ? deuda.gt(0) || linea.activa
            ? 'abierta'
            : 'no_ofrecida'
          : ofrecida
            ? 'por_aceptar'
            : 'no_ofrecida';
    return {
      situacion,
      motivoBloqueo: r.creditoBloqueado ? r.creditoMotivoBloqueo : null,
      limiteUsd: limite.toFixed(2),
      dias,
      hora,
      alcance: c?.alcance ?? linea.parametros.alcance,
      deudaUsd: deuda.toFixed(2),
      disponibleUsd: (situacion === 'abierta' && linea.activa ? limite.sub(deuda) : CERO).toFixed(
        2,
      ),
      venceEn: iso(c?.venceEn),
      venceSiUsaHoy: venceCredito(dias, hora, ahora).toISOString(),
      aceptadoEn: iso(c?.aceptadoEn),
      cuentasCortadas: c?.suscripcionesCortadas.length ?? 0,
      terminosVersion: c?.terminosVersion ?? VERSION_TERMINOS_CREDITO,
    };
  }

  /** Acepta las condiciones que vio. Si cambiaron mientras las leía, tiene que leerlas otra vez. */
  async aceptar(auth: ContextoAuth, e: AceptarCreditoEntrada, cliente: InfoCliente) {
    const propio = await revendedorPropio(auth, this.prisma);
    await this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, propio.id);
      exigirOperativo(r);
      if (await creditoSinSaldar(tx, r.id)) {
        throw new ErrorApp(409, 'CREDITO_YA_ABIERTO', 'Ya tienes un crédito abierto.');
      }
      const v = await this.ver(r.id);
      if (v.situacion !== 'por_aceptar') {
        throw new ErrorApp(409, 'CREDITO_NO_DISPONIBLE', 'Ahora no tienes crédito disponible.');
      }
      const igual =
        v.limiteUsd === e.limiteUsd &&
        v.dias === e.dias &&
        v.hora === e.hora &&
        v.alcance === e.alcance &&
        e.terminosVersion === VERSION_TERMINOS_CREDITO;
      if (!igual) {
        throw new ErrorApp(
          409,
          'CONDICIONES_CAMBIARON',
          'Las condiciones cambiaron mientras las leías. Recarga la página y léelas de nuevo.',
        );
      }
      const c = await tx.creditoRevendedor.create({
        data: {
          revendedorId: r.id,
          limiteUsd: v.limiteUsd,
          dias: v.dias,
          horaCorte: v.hora,
          alcance: v.alcance,
          terminosVersion: e.terminosVersion,
          aceptadoPorId: auth.usuario.id,
        },
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'credito_revendedor.aceptado',
          entidad: 'credito_revendedor',
          entidadId: c.id,
          despues: {
            revendedorId: r.id,
            limiteUsd: v.limiteUsd,
            dias: v.dias,
            hora: v.hora,
            alcance: v.alcance,
            terminosVersion: e.terminosVersion,
          },
          cliente,
        },
        tx,
      );
    });
    return this.ver(propio.id);
  }

  async bloquear(auth: ContextoAuth, id: string, e: BloqueoCreditoEntrada, cliente: InfoCliente) {
    await this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, id);
      const motivo = e.bloqueado ? (e.motivo ?? null) : null;
      await tx.revendedor.update({
        where: { id },
        data: { creditoBloqueado: e.bloqueado, creditoMotivoBloqueo: motivo },
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: e.bloqueado ? 'credito_revendedor.bloqueado' : 'credito_revendedor.desbloqueado',
          entidad: 'revendedor',
          entidadId: id,
          antes: { bloqueado: r.creditoBloqueado, motivo: r.creditoMotivoBloqueo },
          despues: { bloqueado: e.bloqueado, motivo },
          cliente,
        },
        tx,
      );
    });
    return this.ver(id);
  }

  // ── Avisos ─────────────────────────────────────────────────────────────────

  private async avisarPorVencer(
    config: ConfigAutomatizacion<'aviso_credito_revendedor'>,
    ahora: Date,
  ): Promise<ResultadoTarea> {
    const r = new Recuento();
    const abiertos = await this.prisma.creditoRevendedor.findMany({
      where: { estado: 'abierto', venceEn: { gt: ahora } },
      include: {
        revendedor: {
          select: {
            usuarioId: true,
            recargas: { where: { estado: 'en_revision' }, select: { id: true }, take: 1 },
          },
        },
      },
    });
    const hoy = inicioDiaCaracas(ahora).getTime();
    for (const c of abiertos) {
      const faltan = Math.round((inicioDiaCaracas(c.venceEn!).getTime() - hoy) / DIA_MS);
      if (!deudaDe(c).gt(0) || (faltan > 0 && !config.parametros.diasAntes.includes(faltan))) {
        continue;
      }
      if (c.revendedor.recargas.length) {
        r.omitidos += 1;
        continue;
      }
      try {
        const limite = `${fechaLarga(c.venceEn!)} a las ${horaTexto(c.horaCorte)}`;
        const deuda = formatearMonto(deudaDe(c).toFixed(2), 'USD');
        const url = this.correo.urlWeb('/revendedor/saldo');
        r.aviso(
          await this.avisos.avisar({
            plantilla: 'creditoPorVencer',
            destinatario: { usuarioId: c.revendedor.usuarioId },
            claveUnica: `credito_por_vencer:${c.id}:${fechaCaracas(ahora)}`,
            automatizacion: 'aviso_credito_revendedor',
            canales: config.canales,
            entidad: { tipo: 'credito_revendedor', id: c.id },
            // Mañana los días que faltan ya serían otros.
            caducaEn: new Date(Math.min(c.venceEn!.getTime(), hoy + DIA_MS)),
            contenido: (nombre) => ({
              correo: Plantillas.creditoPorVencer(nombre, deuda, limite, faltan, c.alcance, url),
            }),
          }),
        );
      } catch (e) {
        r.error(`Crédito ${c.id}: ${mensajeError(e)}`);
      }
    }
    return r.resultado(
      `${plural(r.procesados, 'revendedor avisado', 'revendedores avisados')}${r.omitidos ? `, ${plural(r.omitidos, 'omitido', 'omitidos')}` : ''}.`,
    );
  }

  // ── Corte ──────────────────────────────────────────────────────────────────

  /**
   * Créditos que pasaron su hora sin pagarse. Un pago reportado antes de la hora detiene el
   * corte mientras el equipo lo revisa. También retoma los que quedaron a medias.
   */
  private async cortarVencidos(ahora: Date): Promise<ResultadoTarea> {
    const r = new Recuento();
    const vencidos = await this.prisma.creditoRevendedor.findMany({
      where: { estado: { in: ['abierto', 'cortado'] }, venceEn: { lte: ahora } },
      select: { id: true, revendedorId: true },
      orderBy: { venceEn: 'asc' },
    });
    for (const v of vencidos) {
      try {
        const c = await this.declararVencido(v.id, v.revendedorId, ahora);
        if (c) await this.cortarCuentas(c, ahora, r);
        else r.omitidos += 1;
      } catch (e) {
        r.error(`Crédito ${v.id}: ${mensajeError(e)}`);
      }
    }
    return r.resultado(
      `${plural(r.procesados, 'cuenta cortada', 'cuentas cortadas')}${r.omitidos ? `, ${plural(r.omitidos, 'sin tocar', 'sin tocar')}` : ''}.`,
    );
  }

  /** Cierra el plazo y bloquea su crédito. Null si ya pagó o espera la revisión de su pago. */
  private declararVencido(
    id: string,
    revendedorId: string,
    ahora: Date,
  ): Promise<CreditoRevendedor | null> {
    return this.prisma.$transaction(async (tx) => {
      const r = await bloquearRevendedor(tx, revendedorId);
      await pagarCredito(tx, this.auditoria, r, null, infoSistema(AGENTE));
      const c = await tx.creditoRevendedor.findUniqueOrThrow({ where: { id } });
      if (c.estado === 'pagado' || !deudaDe(c).gt(0)) return null;
      if (c.estado === 'cortado') return c;
      const enRevision = await tx.recargaSaldo.count({
        where: { revendedorId, estado: 'en_revision', creadoEn: { lte: c.venceEn! } },
      });
      if (enRevision > 0) return null;
      await tx.revendedor.update({
        where: { id: revendedorId },
        data: { creditoBloqueado: true, creditoMotivoBloqueo: MOTIVO_BLOQUEO },
      });
      await this.auditoria.registrar(
        {
          actorId: null,
          accion: 'credito_revendedor.vencido',
          entidad: 'credito_revendedor',
          entidadId: id,
          despues: { deudaUsd: deudaDe(c).toFixed(2), alcance: c.alcance },
          cliente: infoSistema(AGENTE),
        },
        tx,
      );
      return tx.creditoRevendedor.update({
        where: { id },
        data: { estado: 'cortado', cortadoEn: ahora },
      });
    });
  }

  private async cortarCuentas(c: CreditoRevendedor, ahora: Date, r: Recuento): Promise<void> {
    const subs = await this.prisma.suscripcion.findMany({
      where: {
        id: { notIn: c.suscripcionesCortadas },
        estado: { in: ['activa', 'en_gracia'] },
        plan: { tipo: 'suscripcion' },
        ...(c.alcance === 'todas'
          ? { revendedorId: c.revendedorId }
          : { compras: { some: { creditoId: c.id, estado: 'completada' } } }),
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    const cortados: string[] = [];
    const porCambiar: string[] = [];
    const saltados: string[] = [];
    const conError: string[] = [];
    for (const s of subs) {
      // Pudo pagar mientras se cortaban las demás.
      const actual = await this.prisma.creditoRevendedor.findUniqueOrThrow({ where: { id: c.id } });
      if (actual.estado !== 'cortado') break;
      try {
        const hecho = await this.cortes.cortarPorCredito(s.id, MOTIVO_CORTE_CREDITO, ahora);
        if (hecho.saltado) {
          saltados.push(`${hecho.linea}: ${hecho.saltado}`);
          r.omitidos += 1;
          continue;
        }
        await this.prisma.creditoRevendedor.update({
          where: { id: c.id },
          data: { suscripcionesCortadas: { push: s.id } },
        });
        cortados.push(hecho.linea);
        if (hecho.porCambiar) porCambiar.push(`${hecho.linea}: ${hecho.porCambiar}`);
        r.procesados += 1;
      } catch (e) {
        conError.push(`Suscripción ${s.id}: ${mensajeError(e)}`);
        r.error(`Suscripción ${s.id}: ${mensajeError(e)}`);
      }
    }
    const fin = await this.prisma.creditoRevendedor.findUniqueOrThrow({
      where: { id: c.id },
      include: { revendedor: { select: { usuarioId: true, nombreComercial: true } } },
    });
    if (fin.estado === 'pagado' && cortados.length) {
      // Pagó a mitad del corte: que la reactivación vea también lo último que se cortó.
      await encolarTrabajo(this.prisma, {
        tipo: TRABAJO_CREDITO_SALDADO,
        carga: { creditoId: c.id },
        claveUnica: `credito_saldado:${c.id}:${ahora.toISOString()}`,
      });
      return;
    }
    // Al retomar uno viejo sin nada nuevo que cortar no se repite el aviso.
    if (c.cortadoEn?.getTime() !== ahora.getTime() && !cortados.length) return;
    const { revendedor } = fin;
    const deuda = formatearMonto(deudaDe(fin).toFixed(2), 'USD');
    const clave = ahora.toISOString();
    const config = await this.config.leer('corte_credito_revendedor');
    await this.avisos.avisar({
      plantilla: 'creditoCortado',
      destinatario: { usuarioId: revendedor.usuarioId },
      claveUnica: `credito_cortado:${c.id}:${clave}`,
      automatizacion: 'corte_credito_revendedor',
      canales: config.canales,
      entidad: { tipo: 'credito_revendedor', id: c.id },
      contenido: (nombre) => ({
        correo: Plantillas.creditoCortado(
          nombre,
          deuda,
          cortados.length,
          this.correo.urlWeb('/revendedor/saldo'),
        ),
      }),
    });
    const url = this.correo.urlWeb(`/admin/revendedores/${c.revendedorId}`);
    await this.avisarEquipo('creditoCorteEquipo', c.id, clave, (nombre) =>
      Plantillas.creditoCorteEquipo(
        nombre,
        revendedor.nombreComercial,
        deuda,
        { cortados, porCambiar, saltados, conError },
        url,
      ),
    );
  }

  // ── Reactivación al pagar ──────────────────────────────────────────────────

  /** Pagó todo: vuelven los servicios que cortó la deuda y siguen vigentes. */
  private async reactivar(creditoId: string, ahora = new Date()): Promise<void> {
    const c = await this.prisma.creditoRevendedor.findUnique({
      where: { id: creditoId },
      include: { revendedor: { select: { usuarioId: true, nombreComercial: true } } },
    });
    if (c?.estado !== 'pagado') return;
    let vueltos = 0;
    let vencidos = 0;
    const sinPerfil: string[] = [];
    for (const id of c.suscripcionesCortadas) {
      const hecho = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM suscripciones WHERE id = ${id}::uuid FOR UPDATE`;
        const s = await tx.suscripcion.findUniqueOrThrow({
          where: { id },
          include: {
            cliente: { select: { nombre: true } },
            plan: { select: { servicio: { select: { nombre: true } } } },
          },
        });
        // La canceló o la cortó el equipo por otra razón: no se toca.
        if (s.estado !== 'suspendida' || s.motivoSuspension !== MOTIVO_CORTE_CREDITO) return null;
        const vigente = !!s.venceEn && s.venceEn > ahora;
        await tx.suscripcion.update({
          where: { id },
          data: { motivoSuspension: null, ...(vigente ? { estado: 'activa' as const } : {}) },
        });
        if (!vigente) return { vigente, perfil: true, linea: '' };
        await this.suscripciones.evento(
          tx,
          id,
          'recuperacion',
          null,
          'Se pagó el crédito del revendedor',
          { creditoId },
        );
        const perfil = await asignarAutomatico(tx, this.auditoria, id, ahora);
        return {
          vigente,
          perfil: perfil !== null,
          linea: `${s.cliente.nombre} · ${s.plan.servicio.nombre}`,
        };
      });
      if (!hecho) continue;
      if (hecho.vigente) vueltos += 1;
      else vencidos += 1;
      if (!hecho.perfil) sinPerfil.push(hecho.linea);
    }
    const config = await this.config.leer('corte_credito_revendedor');
    await this.avisos.avisar({
      plantilla: 'creditoPagado',
      destinatario: { usuarioId: c.revendedor.usuarioId },
      claveUnica: `credito_pagado:${c.id}`,
      automatizacion: 'corte_credito_revendedor',
      canales: config.canales,
      entidad: { tipo: 'credito_revendedor', id: c.id },
      contenido: (nombre) => ({
        correo: Plantillas.creditoPagado(
          nombre,
          { vueltos, vencidos, esperan: sinPerfil.length },
          this.correo.urlWeb('/revendedor/saldo'),
        ),
      }),
    });
    if (sinPerfil.length) {
      await this.avisarEquipo('creditoSinPerfil', c.id, 'pagado', (nombre) =>
        Plantillas.creditoSinPerfil(
          nombre,
          c.revendedor.nombreComercial,
          sinPerfil,
          this.correo.urlWeb('/admin/suscripciones'),
        ),
      );
    }
  }

  private async avisarEquipo(
    plantilla: 'creditoCorteEquipo' | 'creditoSinPerfil',
    creditoId: string,
    clave: string,
    correo: (nombre: string) => ReturnType<typeof Plantillas.creditoCorteEquipo>,
  ): Promise<void> {
    for (const u of await equipoConPermiso(this.prisma, 'revendedores.gestionar')) {
      await this.avisos.avisar({
        plantilla,
        destinatario: { usuarioId: u.id },
        claveUnica: `${plantilla}:${creditoId}:${clave}:${u.id}`,
        automatizacion: 'corte_credito_revendedor',
        canales: ['correo'],
        entidad: { tipo: 'credito_revendedor', id: creditoId },
        contenido: (nombre) => ({ correo: correo(nombre) }),
      });
    }
  }
}
