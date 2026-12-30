import { randomInt, randomUUID } from 'node:crypto';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { AjustesWhatsApp, Prisma, PrismaClient, SalidaWhatsApp } from '@nv/db';
import {
  type AjustesWhatsAppEntrada,
  AUTOMATIZACIONES,
  dentroDeHorario,
  type PanelAvisosWhatsApp,
  TIPOS_AUTOMATIZACION,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { ConfigAutomatizacionesService } from '../automatizaciones/configuracion.service.js';
import { inicioDiaCaracas, partesCaracas } from '../automatizaciones/horario.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { iso } from '../comun/formato.js';
import { ENTORNO, PRISMA } from '../comun/tokens.js';
import type { Entorno } from '../config/entorno.js';
import type { NombrePlantilla } from '../correo/plantillas.js';
import { WhatsAppQrService } from '../soporte/whatsapp-qr.service.js';
import { contextoSalidaWhatsApp, prioridadDe } from './salidas-whatsapp.js';

const VUELTA_MS = 5_000;
const MAX_INTENTOS = 3;
const REINTENTO_MS = 5 * 60_000;
/** Un envío que lleva tanto «en curso» se cortó a medias (reinicio del servidor). */
const ATASCADO_MS = 5 * 60_000;
/** Lo que espera un aviso si nadie dice otra cosa; pasado ese plazo ya no interesa. */
const VIGENCIA_MS = 24 * 3600_000;
const HORA_MS = 3600_000;

export interface NuevaSalida {
  notificacionId: string;
  clienteId: string | null;
  suscripcionId: string | null;
  telefono: string;
  plantilla: NombrePlantilla;
  texto: string;
  /** Lo que se guarda en la bandeja si el texto lleva datos de acceso. */
  textoBandeja?: string;
  caducaEn?: Date;
}

/**
 * Avisos automáticos por el número propio vinculado con QR. Cualquier proceso los
 * encola; solo el que tiene la conexión (la API) los envía, de uno en uno: con
 * pausas al azar, dentro del horario y con topes por hora y por día, porque los
 * envíos de golpe son lo que hace que WhatsApp bloquee un número.
 */
@Injectable()
export class WhatsAppPropioService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('AvisosWhatsApp');
  private temporizador: NodeJS.Timeout | null = null;
  private vuelta: Promise<unknown> | null = null;
  /** Hasta cuándo dura la pausa tras el último envío. */
  private esperarHasta = 0;

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(ENTORNO) private readonly entorno: Entorno,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(WhatsAppQrService) private readonly qr: WhatsAppQrService,
    @Inject(ConfigAutomatizacionesService) private readonly config: ConfigAutomatizacionesService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.entorno.NODE_ENV === 'test' || !this.entorno.WHATSAPP_QR_EN_ESTE_PROCESO) return;
    this.temporizador = setInterval(() => {
      if (this.vuelta || !this.qr.conectado || Date.now() < this.esperarHasta) return;
      this.vuelta = this.procesar()
        .catch((e: Error) => this.logger.warn(`Error enviando avisos: ${e.message}`))
        .finally(() => {
          this.vuelta = null;
        });
    }, VUELTA_MS);
    this.temporizador.unref();
  }

  async beforeApplicationShutdown(): Promise<void> {
    if (this.temporizador) clearInterval(this.temporizador);
    this.temporizador = null;
    await this.vuelta;
  }

  // ── Encolar ────────────────────────────────────────────────────────────────

  async ajustes(): Promise<AjustesWhatsApp> {
    const fila = await this.prisma.ajustesWhatsApp.findUnique({ where: { id: 1 } });
    if (fila) return fila;
    await this.prisma.ajustesWhatsApp.createMany({ data: [{ id: 1 }], skipDuplicates: true });
    return this.prisma.ajustesWhatsApp.findUniqueOrThrow({ where: { id: 1 } });
  }

  /** ¿Los avisos por WhatsApp salen por el número propio? */
  async activo(): Promise<boolean> {
    return (await this.ajustes()).activo;
  }

  async encolar(s: NuevaSalida, ahora = new Date()): Promise<void> {
    const id = randomUUID();
    await this.prisma.salidaWhatsApp.create({
      data: {
        id,
        notificacionId: s.notificacionId,
        clienteId: s.clienteId,
        suscripcionId: s.suscripcionId,
        telefono: s.telefono,
        plantilla: s.plantilla,
        cuerpoCifrado: this.cifrador.cifrar(s.texto.slice(0, 4096), contextoSalidaWhatsApp(id)),
        textoBandeja: s.textoBandeja?.slice(0, 4096) ?? null,
        prioridad: prioridadDe(s.plantilla),
        programadaPara: ahora,
        caducaEn: s.caducaEn ?? new Date(ahora.getTime() + VIGENCIA_MS),
      },
    });
  }

  // ── Enviar ─────────────────────────────────────────────────────────────────

  /** Una vuelta: descarta lo caducado y, si toca, envía un solo mensaje. */
  async procesar(ahora = new Date()): Promise<'enviado' | 'fallido' | 'nada'> {
    await this.cerrarViejas(ahora);
    const a = await this.ajustes();
    // Con la base en modo ahorro se consulta más despacio cuando no hay nada que hacer.
    const descanso = this.entorno.BASE_AHORRO
      ? this.entorno.TRABAJADOR_PAUSA_MINUTOS * 60_000
      : VUELTA_MS;
    if (!a.activo || !this.qr.conectado) return this.descansar(ahora, descanso);
    const p = partesCaracas(ahora);
    if (!dentroDeHorario(p.hora * 60 + p.minuto, a)) return this.descansar(ahora, 60_000);
    const [hora, dia] = await Promise.all([
      this.enviadasDesde(new Date(ahora.getTime() - HORA_MS)),
      this.enviadasDesde(inicioDiaCaracas(ahora)),
    ]);
    if (hora >= a.maxPorHora || dia >= a.maxPorDia) return this.descansar(ahora, 60_000);
    const s = await this.tomar(ahora);
    if (!s) return this.descansar(ahora, descanso);
    const pausa = randomInt(a.pausaMinSegundos, a.pausaMaxSegundos + 1) * 1000;
    this.esperarHasta = ahora.getTime() + pausa;
    return this.enviar(s, ahora);
  }

  private descansar(ahora: Date, ms: number): 'nada' {
    this.esperarHasta = ahora.getTime() + ms;
    return 'nada';
  }

  private enviadasDesde(desde: Date): Promise<number> {
    return this.prisma.salidaWhatsApp.count({ where: { enviadaEn: { gte: desde } } });
  }

  private async tomar(ahora: Date): Promise<SalidaWhatsApp | null> {
    const [fila] = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE salidas_whatsapp SET estado = 'enviando', intentos = intentos + 1, tomada_en = ${ahora}
      WHERE id = (
        SELECT id FROM salidas_whatsapp
        WHERE estado = 'pendiente' AND programada_para <= ${ahora} AND caduca_en > ${ahora}
        ORDER BY prioridad, programada_para, id
        LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING id`;
    return fila ? this.prisma.salidaWhatsApp.findUniqueOrThrow({ where: { id: fila.id } }) : null;
  }

  private async enviar(s: SalidaWhatsApp, ahora: Date): Promise<'enviado' | 'fallido'> {
    let referencia: string;
    let texto: string;
    try {
      texto = this.cifrador.descifrar(s.cuerpoCifrado!, contextoSalidaWhatsApp(s.id));
      await this.qr.escribiendo(s.telefono).catch(() => undefined);
      ({ referencia } = await this.qr.enviarTexto(s.telefono, texto));
    } catch (e) {
      await this.anotarFallo(s, (e as Error).message, ahora);
      return 'fallido';
    }
    const waId = referencia.slice(0, 160);
    await this.prisma.$transaction([
      this.prisma.salidaWhatsApp.update({
        where: { id: s.id },
        data: { estado: 'enviada', cuerpoCifrado: null, waId, enviadaEn: ahora, error: null },
      }),
      this.prisma.notificacion.update({
        where: { id: s.notificacionId },
        data: {
          estado: 'enviada',
          enviadaEn: ahora,
          referenciaExterna: waId.slice(0, 120),
          error: null,
        },
      }),
    ]);
    // El mensaje ya salió: si guardarlo en la bandeja falla, no se vuelve a enviar.
    await this.guardarEnBandeja(s, waId, s.textoBandeja ?? texto, ahora).catch((e: Error) =>
      this.logger.warn(`Aviso enviado pero no guardado en la bandeja: ${e.message}`),
    );
    return 'enviado';
  }

  private async anotarFallo(s: SalidaWhatsApp, motivo: string, ahora: Date): Promise<void> {
    const error = motivo.slice(0, 300) || 'No se pudo enviar el WhatsApp.';
    // Se cayó la conexión: no es culpa del mensaje, espera a que vuelva sin gastar intentos.
    const sinConexion = !this.qr.conectado;
    if (sinConexion || s.intentos < MAX_INTENTOS) {
      await this.prisma.salidaWhatsApp.update({
        where: { id: s.id },
        data: {
          estado: 'pendiente',
          error,
          ...(sinConexion ? { intentos: { decrement: 1 } } : {}),
          programadaPara: new Date(ahora.getTime() + REINTENTO_MS),
        },
      });
      return;
    }
    await this.cerrar(s, 'fallida', error);
  }

  private async cerrar(
    s: Pick<SalidaWhatsApp, 'id' | 'notificacionId'>,
    estado: 'fallida' | 'cancelada',
    error: string,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.salidaWhatsApp.update({
        where: { id: s.id },
        data: { estado, error, cuerpoCifrado: null },
      }),
      this.prisma.notificacion.update({
        where: { id: s.notificacionId },
        data: { estado: 'fallida', error },
      }),
    ]);
  }

  private async cerrarViejas(ahora: Date): Promise<void> {
    const caducadas = await this.prisma.salidaWhatsApp.findMany({
      where: { estado: 'pendiente', caducaEn: { lte: ahora } },
      select: { id: true, notificacionId: true },
      take: 200,
    });
    for (const s of caducadas) {
      await this.cerrar(
        s,
        'cancelada',
        'No llegó a salir a tiempo (horario, tope o sin conexión).',
      );
    }
    // No se reintenta: puede que sí haya llegado, y repetirlo sería peor que perderlo.
    const atascadas = await this.prisma.salidaWhatsApp.findMany({
      where: { estado: 'enviando', tomadaEn: { lt: new Date(ahora.getTime() - ATASCADO_MS) } },
      select: { id: true, notificacionId: true },
    });
    for (const s of atascadas) {
      await this.cerrar(s, 'fallida', 'Se interrumpió el envío: revisa en el teléfono si llegó.');
    }
  }

  private async guardarEnBandeja(
    s: SalidaWhatsApp,
    waId: string,
    texto: string,
    ahora: Date,
  ): Promise<void> {
    const telefono = s.telefono.replace(/\D/g, '').slice(0, 20);
    const c = await this.prisma.conversacionWhatsApp.upsert({
      where: { telefono },
      create: { telefono, clienteId: s.clienteId, ultimoMensajeEn: ahora },
      update: { ultimoMensajeEn: ahora },
      select: { id: true },
    });
    await this.prisma.mensajeWhatsApp.upsert({
      where: { waId },
      create: {
        conversacionId: c.id,
        direccion: 'saliente',
        texto,
        waId,
        estado: 'enviado',
        creadoEn: ahora,
      },
      update: {},
    });
  }

  // ── Panel ──────────────────────────────────────────────────────────────────

  async panel(ahora = new Date()): Promise<PanelAvisosWhatsApp> {
    const a = await this.ajustes();
    const hoy = inicioDiaCaracas(ahora);
    const conNumero: Prisma.ClienteWhereInput = {
      estado: 'activo',
      contactos: { some: { tipo: 'whatsapp' } },
    };
    const [configs, pendientes, enviadosHoy, enviadosHora, fallidosHoy, total, conPermiso, autor] =
      await Promise.all([
        this.config.todas(),
        this.prisma.salidaWhatsApp.count({ where: { estado: { in: ['pendiente', 'enviando'] } } }),
        this.enviadasDesde(hoy),
        this.enviadasDesde(new Date(ahora.getTime() - HORA_MS)),
        this.prisma.salidaWhatsApp.count({
          where: { estado: { in: ['fallida', 'cancelada'] }, creadaEn: { gte: hoy } },
        }),
        this.prisma.cliente.count({ where: conNumero }),
        this.prisma.cliente.count({
          where: {
            estado: 'activo',
            contactos: { some: { tipo: 'whatsapp', consentimientoEn: { not: null } } },
          },
        }),
        a.actualizadoPorId
          ? this.prisma.usuario.findUnique({
              where: { id: a.actualizadoPorId },
              select: { nombre: true },
            })
          : null,
      ]);
    const porTipo = new Map(configs.map((c) => [c.tipo, c]));
    const { estado, numero } = this.qr.resumen();
    return {
      ajustes: {
        activo: a.activo,
        desdeMinuto: a.desdeMinuto,
        hastaMinuto: a.hastaMinuto,
        pausaMinSegundos: a.pausaMinSegundos,
        pausaMaxSegundos: a.pausaMaxSegundos,
        maxPorHora: a.maxPorHora,
        maxPorDia: a.maxPorDia,
      },
      avisos: this.tiposConWhatsApp().map((tipo) => ({
        tipo,
        nombre: AUTOMATIZACIONES[tipo].nombre,
        activa: porTipo.get(tipo)?.activa ?? false,
        whatsapp: porTipo.get(tipo)?.canales.includes('whatsapp') ?? false,
      })),
      numero: { conectado: estado === 'conectado', telefono: numero },
      cola: { pendientes, enviadosHoy, enviadosHora, fallidosHoy },
      clientes: { conWhatsApp: total, sinPermiso: total - conPermiso },
      actualizadoEn: a.actualizadoPorId ? iso(a.actualizadoEn) : null,
      actualizadoPor: autor?.nombre ?? null,
    };
  }

  private tiposConWhatsApp() {
    return TIPOS_AUTOMATIZACION.filter((t) => AUTOMATIZACIONES[t].canales.includes('whatsapp'));
  }

  async guardar(
    auth: ContextoAuth,
    e: AjustesWhatsAppEntrada,
    cliente: InfoCliente,
  ): Promise<PanelAvisosWhatsApp> {
    const antes = await this.ajustes();
    const { avisos, ...nuevos } = e;
    const configs = avisos ? await this.config.todas() : [];
    await this.prisma.$transaction(async (tx) => {
      await tx.ajustesWhatsApp.update({
        where: { id: 1 },
        data: { ...nuevos, actualizadoPorId: auth.usuario.id },
      });
      if (avisos) {
        for (const tipo of this.tiposConWhatsApp()) {
          const actuales = configs.find((c) => c.tipo === tipo)?.canales ?? ['correo'];
          const quiere = avisos.includes(tipo);
          if (actuales.includes('whatsapp') === quiere) continue;
          const sin = actuales.filter((c) => c !== 'whatsapp');
          await tx.automatizacion.update({
            where: { tipo },
            data: {
              // Sin WhatsApp siempre queda el correo: un aviso encendido no se queda mudo.
              canales: quiere ? [...actuales, 'whatsapp'] : sin.length ? sin : ['correo'],
              actualizadoPorId: auth.usuario.id,
            },
          });
        }
      }
      const { activo, desdeMinuto, hastaMinuto, pausaMinSegundos, pausaMaxSegundos } = antes;
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'avisos_whatsapp.ajustados',
          entidad: 'ajustes_whatsapp',
          entidadId: '1',
          antes: {
            activo,
            desdeMinuto,
            hastaMinuto,
            pausaMinSegundos,
            pausaMaxSegundos,
            maxPorHora: antes.maxPorHora,
            maxPorDia: antes.maxPorDia,
          },
          despues: { ...nuevos, ...(avisos ? { avisos } : {}) },
          cliente,
        },
        tx,
      );
    });
    return this.panel();
  }

  /** Freno de mano: descarta todo lo que espera turno, sin tocar lo que ya salió. */
  async vaciar(auth: ContextoAuth, cliente: InfoCliente): Promise<PanelAvisosWhatsApp> {
    const descartadas = await this.prisma.$transaction(async (tx) => {
      const filas = await tx.$queryRaw<{ notificacion_id: string }[]>`
        UPDATE salidas_whatsapp
        SET estado = 'cancelada', cuerpo_cifrado = NULL, error = 'Descartado desde el panel.'
        WHERE estado = 'pendiente'
        RETURNING notificacion_id`;
      await tx.notificacion.updateMany({
        where: { id: { in: filas.map((f) => f.notificacion_id) } },
        data: { estado: 'omitida', motivo: 'Descartado desde el panel.' },
      });
      return filas.length;
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'avisos_whatsapp.cola_vaciada',
      entidad: 'ajustes_whatsapp',
      entidadId: '1',
      despues: { descartadas },
      cliente,
    });
    return this.panel();
  }
}
