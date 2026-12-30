import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@nv/db';
import {
  esTitular,
  etiquetaPerfil,
  TEXTOS_PLATAFORMA,
  tipoPlataforma,
  type TipoPlataforma,
} from '@nv/shared';
import { NotificacionesService } from '../avisos/notificaciones.service.js';
import type { ConfigAutomatizacion } from '../automatizaciones/configuracion.service.js';
import { EjecutorAutomatizacionesService } from '../automatizaciones/ejecutor.service.js';
import { fechaCaracas, inicioDiaCaracas, partesCaracas } from '../automatizaciones/horario.js';
import {
  equipoConPermiso,
  mensajeError,
  plural,
  Recuento,
  type ResultadoTarea,
} from '../automatizaciones/recuento.js';
import { encolarTrabajo, TRABAJO } from '../automatizaciones/trabajos.js';
import { ErrorApp } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import { CorreoService } from '../correo/correo.service.js';
import { type CorreoRenderizado, type NombrePlantilla, Plantillas } from '../correo/plantillas.js';
import { GestionAutomaticaService } from '../robot/gestion-automatica.service.js';
import { nombreEnPlataforma } from '../robot/leer-plataformas.js';
import { PcsRobotService } from '../robot/pcs-robot.service.js';
import { corteConClave, plataformaDeServicio } from '../robot/robot-comun.js';
import { authSistema, infoSistema } from './actor-sistema.js';
import { CortesService } from './cortes.service.js';

const AGENTE = 'Corte automático';

const SELECCION = {
  id: true,
  venceEn: true,
  revendedorId: true,
  clienteId: true,
  cliente: {
    select: {
      nombre: true,
      notas: { where: { tipo: 'no_cortar', hechaEn: null }, select: { id: true }, take: 1 },
      pagos: { where: { estado: 'en_revision' }, select: { id: true }, take: 1 },
      recargasBilletera: { where: { estado: 'en_revision' }, select: { id: true }, take: 1 },
    },
  },
  revendedor: {
    select: { recargas: { where: { estado: 'en_revision' }, select: { id: true }, take: 1 } },
  },
  plan: { select: { servicio: { select: { nombre: true } } } },
  perfilCuenta: {
    select: {
      id: true,
      numero: true,
      nombre: true,
      usuarioMiembroCifrado: true,
      cuentaId: true,
      cuenta: { select: { pista: true, modo: true } },
    },
  },
} satisfies Prisma.SuscripcionSelect;
type Fila = Prisma.SuscripcionGetPayload<{ select: typeof SELECCION }>;

/**
 * Libera solo, a la hora elegida, el perfil de quien no renovó. Es el mismo corte de
 * Cobros → Cortes, uno por uno y con estas defensas: solo lo que venció hoy o hace
 * pocos días (encenderlo no barre la lista vieja), nunca a quien tiene un pago en
 * revisión o una nota «No cortar», y si hay más de lo normal no corta a nadie.
 */
@Injectable()
export class CorteAutomaticoService implements OnModuleInit {
  private readonly logger = new Logger('CorteAutomatico');

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(EjecutorAutomatizacionesService)
    private readonly ejecutor: EjecutorAutomatizacionesService,
    @Inject(CortesService) private readonly cortes: CortesService,
    @Inject(NotificacionesService) private readonly avisos: NotificacionesService,
    @Inject(CorreoService) private readonly correo: CorreoService,
    @Inject(GestionAutomaticaService) private readonly robot: GestionAutomaticaService,
    @Inject(PcsRobotService) private readonly pcs: PcsRobotService,
  ) {}

  onModuleInit(): void {
    this.ejecutor.registrarTarea('corte_automatico', (config, ahora) =>
      this.ejecutar(config as ConfigAutomatizacion<'corte_automatico'>, ahora),
    );
  }

  /** A quién le tocaría: vencidos de hoy (pasada la hora) y de los últimos `diasAtras` días. */
  private candidatos(
    p: ConfigAutomatizacion<'corte_automatico'>['parametros'],
    ahora: Date,
  ): Promise<Fila[]> {
    // «Ejecutar ahora» antes de la hora no corta a quien todavía tiene plazo hoy.
    const pasoHora = partesCaracas(ahora).hora >= p.hora;
    return this.prisma.suscripcion.findMany({
      where: {
        estado: { in: ['activa', 'en_gracia', 'suspendida', 'vencida'] },
        plan: { tipo: 'suscripcion' },
        venceEn: {
          gte: inicioDiaCaracas(ahora, -p.diasAtras),
          lt: inicioDiaCaracas(ahora, pasoHora ? 1 : 0),
        },
        perfilCuenta: { is: { estado: 'asignado' } },
      },
      select: SELECCION,
      orderBy: [{ venceEn: 'asc' }, { id: 'asc' }],
    });
  }

  async ejecutar(
    config: ConfigAutomatizacion<'corte_automatico'>,
    ahora: Date,
  ): Promise<ResultadoTarea> {
    const r = new Recuento();
    const todos = await this.candidatos(config.parametros, ahora);
    const saltados: string[] = [];
    const porCortar: Fila[] = [];
    for (const s of todos) {
      const motivo = this.motivoParaSaltar(s);
      if (motivo) {
        saltados.push(`${this.linea(s)}: ${motivo}`);
        r.omitidos += 1;
      } else porCortar.push(s);
    }
    const dia = fechaCaracas(ahora);
    const tope = config.parametros.maxPorNoche;
    if (porCortar.length > tope) {
      await this.avisarEquipo('corteDetenido', dia, (nombre, url) =>
        Plantillas.corteDetenido(nombre, porCortar.length, tope, url),
      );
      r.error(`Había ${porCortar.length} cortes y el tope es ${tope}: no se cortó a nadie.`);
      return r.resultado(
        `Detenido: ${porCortar.length} perfiles por liberar superan el tope de ${tope}. No se cortó a nadie.`,
      );
    }

    const conRobot = await this.hayRobot();
    const cortados: string[] = [];
    const porCambiar: string[] = [];
    const conError: string[] = [];
    for (const s of porCortar) {
      const linea = this.linea(s);
      try {
        await this.cortarUno(s, ahora);
        cortados.push(linea);
        r.procesados += 1;
        if (!(conRobot && (await this.pedirAlRobot(s)))) {
          porCambiar.push(`${linea}: ${this.queCambiar(s)}`);
        }
      } catch (e) {
        // Lo cortó otra persona o renovó mientras tanto: ya no hay nada que hacer.
        if (
          e instanceof ErrorApp &&
          ['SIN_LUGAR', 'YA_RENOVO', 'NO_ENCONTRADO'].includes(e.codigo)
        ) {
          r.omitidos += 1;
          continue;
        }
        conError.push(`${linea}: ${mensajeError(e)}`);
        r.error(`Suscripción ${s.id}: ${mensajeError(e)}`);
      }
    }
    if (cortados.length || conError.length) {
      await this.avisarEquipo('corteAutomatico', `${dia}:${ahora.toISOString()}`, (nombre, url) =>
        Plantillas.corteAutomatico(nombre, { cortados, porCambiar, saltados, conError }, url),
      );
    }
    const partes = [plural(r.procesados, 'perfil liberado', 'perfiles liberados')];
    if (r.omitidos) partes.push(plural(r.omitidos, 'sin tocar', 'sin tocar'));
    if (r.errores) partes.push(plural(r.errores, 'con error', 'con error'));
    return r.resultado(`${partes.join(', ')}.`);
  }

  /**
   * Corta un servicio porque su revendedor no pagó el crédito: aunque no haya vencido y
   * con el motivo que verá el cliente. Devuelve qué falta por cambiar a mano, o por qué no
   * se tocó. Sin perfil que liberar (p. ej. un código), solo se suspende.
   */
  async cortarPorCredito(
    id: string,
    motivo: string,
    ahora: Date,
  ): Promise<{ linea: string; porCambiar: string | null; saltado: string | null }> {
    const s = await this.prisma.suscripcion.findUniqueOrThrow({ where: { id }, select: SELECCION });
    const linea = s.perfilCuenta
      ? this.linea(s)
      : `${s.cliente.nombre} · ${s.plan.servicio.nombre}`;
    if (s.cliente.notas.length) {
      return { linea, porCambiar: null, saltado: 'tiene una nota «No cortar»' };
    }
    if (!s.perfilCuenta) {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.suscripcion.updateMany({
          where: { id, estado: { in: ['activa', 'en_gracia'] } },
          data: { estado: 'suspendida', motivoSuspension: motivo },
        });
        if (count) {
          await tx.eventoSuscripcion.create({
            data: { suscripcionId: id, tipo: 'suspension', motivo, datos: { corte: true } },
          });
        }
      });
      return {
        linea,
        porCambiar: 'no tiene perfil de NV: revisa si hay que quitarle el acceso',
        saltado: null,
      };
    }
    await this.cortes.cortar(authSistema(), id, { motivo }, infoSistema(AGENTE), ahora, true);
    const conRobot = (await this.hayRobot()) && (await this.pedirAlRobot(s));
    return { linea, porCambiar: conRobot ? null : this.queCambiar(s), saltado: null };
  }

  private motivoParaSaltar(s: Fila): string | null {
    if (s.cliente.notas.length) return 'tiene una nota «No cortar»';
    if (s.cliente.pagos.length || s.cliente.recargasBilletera.length) {
      return 'tiene un pago en revisión';
    }
    if (s.revendedor?.recargas.length) return 'su revendedor tiene una recarga en revisión';
    return null;
  }

  private linea(s: Fila): string {
    const p = s.perfilCuenta!;
    const servicio = s.plan.servicio.nombre;
    const lugar = etiquetaPerfil(tipoPlataforma(servicio), p.numero, p.nombre);
    return `${s.cliente.nombre} · ${servicio} (${p.cuenta.pista}, ${lugar})`;
  }

  private async cortarUno(s: Fila, ahora: Date): Promise<void> {
    // Pudo renovar entre la lista y su turno: la fecha manda.
    const actual = await this.prisma.suscripcion.findUnique({
      where: { id: s.id },
      select: { venceEn: true },
    });
    if (actual?.venceEn?.getTime() !== s.venceEn?.getTime()) {
      throw new ErrorApp(409, 'YA_RENOVO', 'Renovó antes del corte.');
    }
    await this.cortes.cortar(authSistema(), s.id, {}, infoSistema(AGENTE), ahora, true);
    if (s.revendedorId === null) {
      // El mismo aviso que recibe quien se queda sin servicio; su clave única evita repetirlo.
      await encolarTrabajo(this.prisma, {
        tipo: TRABAJO.avisoSuscripcion,
        carga: { automatizacion: 'aviso_suspension', suscripcionId: s.id },
        claveUnica: `aviso_suspension:${s.id}:${s.venceEn!.toISOString()}`,
      });
    }
  }

  /** ¿Hay una PC con NV ACCESS conectada ahora que pueda cambiar los PIN? */
  private async hayRobot(): Promise<boolean> {
    if (await this.pcs.apagada()) return false;
    return (await this.pcs.listarPcs()).some((pc) => pc.programa === 'nv_access' && pc.conectada);
  }

  /**
   * Con el perfil ya libre, NV ACCESS cierra los dispositivos y pone un PIN nuevo. En las
   * plataformas donde cortar cambia la clave de toda la cuenta lo decide una persona,
   * porque deja fuera también a los clientes que sí pagaron.
   */
  private async pedirAlRobot(s: Fila): Promise<boolean> {
    const servicio = s.plan.servicio.nombre;
    const plataforma = plataformaDeServicio(servicio);
    if (!plataforma || corteConClave(plataforma) || tipoPlataforma(servicio) !== 'perfiles') {
      return false;
    }
    const p = s.perfilCuenta!;
    try {
      await this.robot.pedir(
        authSistema(),
        plataforma,
        p.cuentaId,
        {
          tipo: 'cortar_cliente',
          perfilId: p.id,
          nombreWeb: nombreEnPlataforma({ numero: p.numero, cliente: s.cliente.nombre }),
        },
        infoSistema(AGENTE),
      );
      return true;
    } catch (e) {
      this.logger.warn(`NV ACCESS no pudo tomar un corte: ${mensajeError(e)}`);
      return false;
    }
  }

  private queCambiar(s: Fila): string {
    const p = s.perfilCuenta!;
    const tipo: TipoPlataforma = tipoPlataforma(s.plan.servicio.nombre);
    if (tipo === 'familiar' && p.usuarioMiembroCifrado && !esTitular(tipo, p.numero)) {
      return 'sácalo del plan familiar';
    }
    return TEXTOS_PLATAFORMA[tipo].usaPin && p.cuenta.modo !== 'completa'
      ? 'cambia el PIN de su perfil'
      : 'cambia la clave de la cuenta';
  }

  private async avisarEquipo(
    plantilla: NombrePlantilla,
    clave: string,
    correo: (nombre: string, url: string) => CorreoRenderizado,
  ): Promise<void> {
    const url = this.correo.urlWeb('/admin/suscripciones/cortes');
    for (const u of await equipoConPermiso(this.prisma, 'suscripciones.gestionar')) {
      await this.avisos.avisar({
        plantilla,
        destinatario: { usuarioId: u.id },
        claveUnica: `corte_automatico:${plantilla}:${clave}:${u.id}`,
        automatizacion: 'corte_automatico',
        canales: ['correo'],
        contenido: (nombre) => ({ correo: correo(nombre, url) }),
      });
    }
  }
}
