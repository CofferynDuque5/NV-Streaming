import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { AjustesTelegram, PrismaClient } from '@nv/db';
import {
  type AjustesTelegramEntrada,
  AUTOMATIZACIONES,
  enlaceBotTelegram,
  type PanelTelegram,
  TELEGRAM_MAX_TEXTO,
  TIPOS_AUTOMATIZACION,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { ConfigAutomatizacionesService } from '../automatizaciones/configuracion.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp } from '../comun/errores.js';
import { ENTORNO, PRISMA } from '../comun/tokens.js';
import type { Entorno } from '../config/entorno.js';
import type {
  CanalConversacion,
  MedioSaliente,
  MensajeRef,
} from '../soporte/canal-conversacion.js';
import {
  ErrorTelegram,
  negritasDeTelegram,
  type NovedadTelegram,
  TelegramApi,
} from './telegram-api.js';
import {
  archivoDeRef,
  chatDeDireccion,
  direccionTelegram,
  idMensajeTelegram,
  numeroDeMensaje,
} from './telegram-chats.js';

/** Contexto de cifrado del token del bot (hay una sola fila). */
export const CONTEXTO_TOKEN_TELEGRAM = 'telegram:token';

const MAX_BAJAR_BYTES = 16 * 1024 * 1024;
/** Si Telegram pide esperar más que esto, el mensaje se da por fallido. */
const MAX_ESPERA_SEGUNDOS = 30;
const REINTENTO_MIN_MS = 5_000;
const REINTENTO_MAX_MS = 5 * 60_000;
/** Una novedad que falla tantas veces seguidas se salta para no atascar las demás. */
const MAX_FALLOS_NOVEDAD = 5;

const pausa = (ms: number, corte?: AbortSignal) =>
  new Promise<void>((listo) => {
    const t = setTimeout(listo, ms);
    corte?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        listo();
      },
      { once: true },
    );
  });

/** Quién atiende lo que llega al bot. */
export interface ReceptorTelegram {
  recibir(n: NovedadTelegram): Promise<void>;
}

/**
 * Bot de Telegram de la empresa: conexión, envío y escucha. No necesita dirección pública ni
 * variables: la API pregunta a Telegram y Telegram responde en cuanto llega algo. Solo un
 * proceso puede preguntar (el mismo que tiene el WhatsApp vinculado); enviar, cualquiera.
 */
@Injectable()
export class TelegramBotService
  implements CanalConversacion, OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger('Telegram');
  private receptor: ReceptorTelegram | null = null;
  private corte: AbortController | null = null;
  private escucha: Promise<void> | null = null;
  private error: string | null = null;
  /** Hay bot guardado (según lo último que se leyó). */
  conectado = false;

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(ENTORNO) private readonly entorno: Entorno,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(ConfigAutomatizacionesService) private readonly config: ConfigAutomatizacionesService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.entorno.NODE_ENV === 'test') return;
    // Sin esperar: Telegram o la base caídos no deben frenar el arranque.
    void this.arrancar();
  }

  private async arrancar(): Promise<void> {
    try {
      await this.empezar();
    } catch (e) {
      this.logger.warn(`Sin arrancar, se intenta de nuevo: ${(e as Error).message}`);
      setTimeout(() => void this.arrancar(), REINTENTO_MAX_MS / 10).unref();
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.parar();
  }

  atender(receptor: ReceptorTelegram): void {
    this.receptor = receptor;
  }

  // ── Conexión ───────────────────────────────────────────────────────────────

  /** El bot conectado, o nulo. */
  async ajustes(): Promise<AjustesTelegram | null> {
    const fila = await this.prisma.ajustesTelegram.findUnique({ where: { id: 1 } });
    this.conectado = fila !== null;
    return fila;
  }

  /** ¿Salen avisos automáticos por Telegram? */
  async activo(): Promise<boolean> {
    return (await this.ajustes())?.activo ?? false;
  }

  private abrir(fila: AjustesTelegram): TelegramApi {
    return new TelegramApi(this.cifrador.descifrar(fila.tokenCifrado, CONTEXTO_TOKEN_TELEGRAM));
  }

  private async api(): Promise<TelegramApi> {
    const fila = await this.ajustes();
    if (!fila) throw new ErrorTelegram('No hay un bot de Telegram conectado.');
    return this.abrir(fila);
  }

  async conectar(auth: ContextoAuth, token: string, cliente: InfoCliente): Promise<PanelTelegram> {
    const api = new TelegramApi(token);
    let bot: { usuario: string; nombre: string };
    try {
      const yo = await api.yo();
      if (!yo.is_bot || !yo.username) throw new ErrorTelegram('Ese token no es de un bot.');
      bot = {
        usuario: yo.username.slice(0, 64),
        nombre: (yo.first_name ?? yo.username).slice(0, 120),
      };
      await api.preparar();
    } catch (e) {
      const rechazado = e instanceof ErrorTelegram && e.codigo !== null;
      throw new ErrorApp(
        rechazado ? 422 : 502,
        rechazado ? 'TOKEN_INVALIDO' : 'TELEGRAM_SIN_RESPUESTA',
        (e as Error).message,
      );
    }
    await this.parar();
    const datos = {
      tokenCifrado: this.cifrador.cifrar(token, CONTEXTO_TOKEN_TELEGRAM),
      botUsuario: bot.usuario,
      botNombre: bot.nombre,
      conectadoEn: new Date(),
      actualizadoPorId: auth.usuario.id,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.ajustesTelegram.upsert({
        where: { id: 1 },
        create: { id: 1, ...datos },
        update: datos,
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'telegram.conectado',
          entidad: 'ajustes_telegram',
          entidadId: '1',
          despues: { bot: bot.usuario },
          cliente,
        },
        tx,
      );
    });
    if (this.entorno.NODE_ENV !== 'test') await this.empezar();
    return this.panel();
  }

  async desconectar(auth: ContextoAuth, cliente: InfoCliente): Promise<PanelTelegram> {
    await this.parar();
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.ajustesTelegram.deleteMany({ where: { id: 1 } });
      if (!count) return;
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'telegram.desconectado',
          entidad: 'ajustes_telegram',
          entidadId: '1',
          cliente,
        },
        tx,
      );
    });
    return this.panel();
  }

  // ── Escucha ────────────────────────────────────────────────────────────────

  private async empezar(): Promise<void> {
    if (!this.entorno.WHATSAPP_QR_EN_ESTE_PROCESO || this.corte) return;
    const fila = await this.ajustes();
    if (!fila || this.corte) return;
    this.corte = new AbortController();
    this.escucha = this.escuchar(this.abrir(fila), this.corte.signal);
  }

  private async parar(): Promise<void> {
    this.corte?.abort();
    await this.escucha;
    this.corte = null;
    this.escucha = null;
    this.error = null;
  }

  /** Pregunta sin parar hasta que se corta. Con nada nuevo no toca la base. */
  async escuchar(api: TelegramApi, corte: AbortSignal): Promise<void> {
    let desde: number | null = null;
    let espera = REINTENTO_MIN_MS;
    let fallos = 0;
    while (!corte.aborted) {
      try {
        const novedades = await api.novedades(desde, corte);
        this.error = null;
        for (const n of novedades) {
          if (corte.aborted) return;
          try {
            await this.receptor?.recibir(n);
          } catch (e) {
            // Sin avanzar, Telegram la vuelve a dar: una caída de la base no pierde mensajes.
            fallos += 1;
            if (fallos < MAX_FALLOS_NOVEDAD) throw e;
            this.logger.error(`Se saltó un mensaje que falló ${fallos} veces.`);
          }
          fallos = 0;
          desde = n.update_id + 1;
        }
        espera = REINTENTO_MIN_MS;
      } catch (e) {
        if (corte.aborted) return;
        if (e instanceof ErrorTelegram) {
          this.error = e.message;
          if (e.codigo === 401 || e.codigo === 404) {
            this.logger.warn('El token del bot ya no sirve: se deja de escuchar.');
            return;
          }
        }
        this.logger.warn(`Reintento en ${espera / 1000} s: ${(e as Error).message}`);
        await pausa(espera, corte);
        espera = Math.min(espera * 2, REINTENTO_MAX_MS);
      }
    }
  }

  // ── Envío (CanalConversacion) ──────────────────────────────────────────────

  /** Repite solo si Telegram dice que no lo recibió (429): otro fallo pudo haber llegado. */
  private async enviar<T>(direccion: string, accion: (api: TelegramApi) => Promise<T>): Promise<T> {
    const api = await this.api();
    for (let intento = 0; ; intento += 1) {
      try {
        return await accion(api);
      } catch (e) {
        const espera = e instanceof ErrorTelegram && e.codigo === 429 ? e.esperarSegundos : null;
        if (espera !== null && espera <= MAX_ESPERA_SEGUNDOS && intento < 2) {
          await pausa(espera * 1000);
          continue;
        }
        if (e instanceof ErrorTelegram && e.codigo === 403) {
          await this.prisma.vinculoTelegram.updateMany({
            where: { chatId: BigInt(chatDeDireccion(direccion)) },
            data: { bloqueadoEn: new Date() },
          });
        }
        throw e;
      }
    }
  }

  async enviarTexto(
    direccion: string,
    texto: string,
    cita?: MensajeRef,
    opciones: { negritas?: boolean; teclado?: Record<string, unknown> } = {},
  ): Promise<{ referencia: string }> {
    const cortado = texto.slice(0, TELEGRAM_MAX_TEXTO);
    const contenido = opciones.negritas ? negritasDeTelegram(cortado) : { texto: cortado };
    const m = await this.enviar(direccion, (api) =>
      api.enviarTexto({
        chatId: chatDeDireccion(direccion),
        ...contenido,
        ...(cita ? { responderA: numeroDeMensaje(cita.waId) } : {}),
        ...(opciones.teclado ? { teclado: opciones.teclado } : {}),
      }),
    );
    return { referencia: idMensajeTelegram(direccion, m.message_id) };
  }

  async enviarMedio(direccion: string, m: MedioSaliente): Promise<{ referencia: string }> {
    const r = await this.enviar(direccion, (api) =>
      api.enviarArchivo({
        chatId: chatDeDireccion(direccion),
        tipo: m.tipo,
        contenido: m.contenido,
        mime: m.mime,
        ...(m.texto ? { texto: m.texto } : {}),
        ...(m.segundos ? { segundos: m.segundos } : {}),
        ...(m.cita ? { responderA: numeroDeMensaje(m.cita.waId) } : {}),
      }),
    );
    return { referencia: idMensajeTelegram(direccion, r.message_id) };
  }

  async reaccionar(direccion: string, m: MensajeRef, emoji: string): Promise<void> {
    const api = await this.api();
    await api.reaccionar(chatDeDireccion(direccion), numeroDeMensaje(m.waId), emoji);
  }

  async eliminarParaTodos(direccion: string, id: string): Promise<void> {
    await (await this.api()).eliminar(chatDeDireccion(direccion), numeroDeMensaje(id));
  }

  async escribiendo(direccion: string, grabando = false): Promise<void> {
    await (await this.api()).escribiendo(chatDeDireccion(direccion), grabando);
  }

  async bajarMedio(ref: string): Promise<Buffer> {
    return (await this.api()).bajar(archivoDeRef(ref), MAX_BAJAR_BYTES);
  }

  /** Aviso automático: sale y queda en la conversación (con las claves ocultas, si las lleva). */
  async enviarAviso(
    chatId: string,
    texto: string,
    textoBandeja: string | undefined,
    clienteId: string | null,
  ): Promise<{ referencia: string }> {
    const telefono = direccionTelegram(chatId);
    const { referencia } = await this.enviarTexto(telefono, texto);
    const ahora = new Date();
    // El mensaje ya salió: si guardarlo falla, no se vuelve a enviar.
    await this.prisma.conversacionWhatsApp
      .upsert({
        where: { telefono },
        create: { telefono, canal: 'telegram', clienteId, ultimoMensajeEn: ahora },
        update: { ultimoMensajeEn: ahora },
        select: { id: true },
      })
      .then((c) =>
        this.prisma.mensajeWhatsApp.create({
          data: {
            conversacionId: c.id,
            direccion: 'saliente',
            texto: (textoBandeja ?? texto).slice(0, 4096),
            waId: referencia,
            estado: 'enviado',
            creadoEn: ahora,
          },
        }),
      )
      .catch((e: Error) =>
        this.logger.warn(`Aviso enviado pero no guardado en la bandeja: ${e.message}`),
      );
    return { referencia };
  }

  // ── Panel ──────────────────────────────────────────────────────────────────

  private tipos() {
    return TIPOS_AUTOMATIZACION.filter((t) => AUTOMATIZACIONES[t].canales.includes('telegram'));
  }

  async panel(): Promise<PanelTelegram> {
    const [a, configs, clientes, clientesActivos, revendedores] = await Promise.all([
      this.ajustes(),
      this.config.todas(),
      this.prisma.vinculoTelegram.count({
        where: { clienteId: { not: null }, bloqueadoEn: null },
      }),
      this.prisma.cliente.count({ where: { estado: 'activo' } }),
      this.prisma.vinculoTelegram.count({
        where: { revendedorId: { not: null }, bloqueadoEn: null },
      }),
    ]);
    const porTipo = new Map(configs.map((c) => [c.tipo, c]));
    return {
      bot: a
        ? {
            usuario: a.botUsuario,
            nombre: a.botNombre,
            enlace: enlaceBotTelegram(a.botUsuario),
            conectadoEn: a.conectadoEn.toISOString(),
          }
        : null,
      escuchando: Boolean(this.corte) && this.error === null,
      error: this.error,
      activo: a?.activo ?? false,
      avisos: this.tipos().map((tipo) => ({
        tipo,
        nombre: AUTOMATIZACIONES[tipo].nombre,
        activa: porTipo.get(tipo)?.activa ?? false,
        telegram: porTipo.get(tipo)?.canales.includes('telegram') ?? false,
      })),
      vinculados: { clientes, clientesActivos, revendedores },
    };
  }

  async guardar(
    auth: ContextoAuth,
    e: AjustesTelegramEntrada,
    cliente: InfoCliente,
  ): Promise<PanelTelegram> {
    const antes = await this.ajustes();
    if (!antes) {
      throw new ErrorApp(409, 'TELEGRAM_SIN_CONECTAR', 'Primero conecta el bot de Telegram.');
    }
    const configs = await this.config.todas();
    await this.prisma.$transaction(async (tx) => {
      await tx.ajustesTelegram.update({
        where: { id: 1 },
        data: { activo: e.activo, actualizadoPorId: auth.usuario.id },
      });
      for (const tipo of this.tipos()) {
        const actuales = configs.find((c) => c.tipo === tipo)?.canales ?? ['correo'];
        const quiere = e.avisos.includes(tipo);
        if (actuales.includes('telegram') === quiere) continue;
        const sin = actuales.filter((c) => c !== 'telegram');
        await tx.automatizacion.update({
          where: { tipo },
          data: {
            // Sin Telegram siempre queda el correo: un aviso encendido no se queda mudo.
            canales: quiere ? [...actuales, 'telegram'] : sin.length ? sin : ['correo'],
            actualizadoPorId: auth.usuario.id,
          },
        });
      }
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'telegram.ajustado',
          entidad: 'ajustes_telegram',
          entidadId: '1',
          antes: { activo: antes.activo },
          despues: { activo: e.activo, avisos: e.avisos },
          cliente,
        },
        tx,
      );
    });
    return this.panel();
  }
}
