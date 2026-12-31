import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Factura, PrismaClient } from '@nv/db';
import {
  type CanalChat,
  leerIntencionDePago,
  mensajeMetodos,
  mensajeMonto,
  mensajeMontoYMetodos,
  type MetodoChat,
  metodosOfrecidos,
  type Moneda,
  TIPO_BOT_METODOS,
  TIPO_BOT_MONTO,
} from '@nv/shared';
import { ConfigAutomatizacionesService } from '../automatizaciones/configuracion.service.js';
import { TelegramBotService } from '../avisos/telegram-bot.service.js';
import { type CanalWhatsApp, WHATSAPP } from '../avisos/whatsapp.js';
import { DIA_MS, fechaLarga } from '../automatizaciones/horario.js';
import { INCLUIR_PLAN, type PlanCompleto } from '../catalogo/catalogo.service.js';
import { FacturacionService } from '../cobros/facturacion.service.js';
import { PRISMA } from '../comun/tokens.js';
import { CERO, type Dec, redondear } from '../dinero/dinero.js';
import { MetodosCobroService } from '../dinero/metodos-cobro.service.js';
import { TasasService } from '../dinero/tasas.service.js';
import { deudaDe } from '../revendedores/credito.js';
import { WhatsAppQrService } from './whatsapp-qr.service.js';

const MINUTO_MS = 60_000;
/** Lo que llega tarde (el número estuvo desconectado) lo atiende una persona. */
const MAX_ATRASO_MS = 10 * MINUTO_MS;
/** Tope por chat y día: si el otro lado también contesta solo, no se quedan hablando. */
const MAX_RESPUESTAS_DIA = 8;
/** Renovaciones que se pueden pagar: las que vencen pronto o vencieron hace poco. */
const DIAS_ANTES = 10;
const DIAS_DESPUES = 15;
const MAX_CONCEPTOS = 10;

interface Pendiente {
  concepto: string;
  en: (moneda: Moneda) => Promise<Dec>;
}

export interface MensajeChat {
  canal: CanalChat;
  conversacionId: string;
  telefono: string;
  /** Revendedor dueño de ese Telegram; por WhatsApp se busca con el teléfono. */
  revendedorId: string | null;
  texto: string;
  fecha: Date;
}

/**
 * Contesta por WhatsApp o Telegram a quien pregunta cómo pagar: primero el método y luego el monto en
 * la moneda de ese método. Solo informa: no crea facturas ni confirma pagos. Ante la duda se
 * calla y el mensaje queda sin leer para el equipo.
 */
@Injectable()
export class CobroChatService {
  private readonly logger = new Logger('CobroChat');

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(ConfigAutomatizacionesService) private readonly config: ConfigAutomatizacionesService,
    @Inject(FacturacionService) private readonly facturacion: FacturacionService,
    @Inject(MetodosCobroService) private readonly metodos: MetodosCobroService,
    @Inject(TasasService) private readonly tasas: TasasService,
    @Inject(WhatsAppQrService) private readonly qr: WhatsAppQrService,
    @Inject(WHATSAPP) private readonly canal: CanalWhatsApp,
    @Inject(TelegramBotService) private readonly telegram: TelegramBotService,
  ) {}

  /** Nunca falla: el mensaje del cliente ya está guardado y el equipo lo ve igual. */
  async atender(m: MensajeChat): Promise<void> {
    try {
      const r = await this.respuesta(m);
      if (r) await this.enviar(m, r.tipo, r.texto);
    } catch (e) {
      this.logger.warn(`No se pudo contestar un cobro por chat: ${(e as Error).message}`);
    }
  }

  private async respuesta(m: MensajeChat): Promise<{ tipo: string; texto: string } | null> {
    const ahora = Date.now();
    if (ahora - m.fecha.getTime() > MAX_ATRASO_MS) return null;
    const { activa, canales, parametros } = await this.config.leer('cobro_por_chat');
    if (!activa || !canales.includes(m.canal)) return null;

    const tasas = await this.tasas.mapa();
    const metodos: MetodoChat[] = (
      await this.metodos.listar({ soloActivos: true, tipo: 'manual' })
    ).filter((x) => x.moneda === 'USD' || tasas.has(x.moneda));
    const ultimo = await this.ultimoNuestro(m.conversacionId);
    const lista =
      ultimo?.tipo === TIPO_BOT_METODOS && ahora - ultimo.creadoEn.getTime() < DIA_MS
        ? metodosOfrecidos(ultimo.texto, metodos)
        : null;
    const pide = leerIntencionDePago(m.texto, metodos, lista?.length ? lista : null);
    if (!pide || (await this.hayQueCallar(m, parametros.pausaMinutos, ahora))) {
      return null;
    }

    const { nombre, pendientes } = await this.porPagar(m, new Date(ahora));
    if (pendientes.length === 0 || metodos.length === 0) return null;
    const montos = async (moneda: Moneda) => {
      const items = await Promise.all(
        pendientes.map(async (p) => ({ concepto: p.concepto, monto: await p.en(moneda) })),
      );
      return {
        items: items.map((i) => ({ concepto: i.concepto, monto: i.monto.toFixed(2) })),
        total: items.reduce((t, i) => t.add(i.monto), CERO).toFixed(2),
      };
    };
    const conMetodo = async (metodo: MetodoChat) => {
      const { items, total } = await montos(metodo.moneda);
      return { tipo: TIPO_BOT_MONTO, texto: mensajeMonto(metodo, items, total) };
    };

    if (pide.tipo === 'metodo') {
      return conMetodo(metodos.find((x) => x.id === pide.metodoId)!);
    }
    if (pide.tipo === 'moneda') {
      const deMoneda = metodos.filter((x) => x.moneda === pide.moneda);
      if (deMoneda.length === 1) return conMetodo(deMoneda[0]!);
      const { items, total } = await montos(pide.moneda);
      return {
        tipo: TIPO_BOT_METODOS,
        texto: mensajeMontoYMetodos(pide.moneda, items, total, deMoneda),
      };
    }
    if (metodos.length === 1) return conMetodo(metodos[0]!);
    return {
      tipo: TIPO_BOT_METODOS,
      texto: mensajeMetodos(
        nombre,
        pendientes.map((p) => p.concepto),
        metodos,
      ),
    };
  }

  private ultimoNuestro(conversacionId: string) {
    return this.prisma.mensajeWhatsApp.findFirst({
      where: { conversacionId, direccion: 'saliente' },
      orderBy: { creadoEn: 'desc' },
      select: { tipo: true, texto: true, creadoEn: true },
    });
  }

  /** ¿Una persona del equipo está en ese chat, o ya se contestó demasiado hoy? */
  private async hayQueCallar(
    { conversacionId, canal }: MensajeChat,
    pausaMinutos: number,
    ahora: number,
  ): Promise<boolean> {
    const automaticas = await this.prisma.mensajeWhatsApp.count({
      where: {
        conversacionId,
        tipo: { startsWith: 'bot_' },
        creadoEn: { gte: new Date(ahora - DIA_MS) },
      },
    });
    if (automaticas >= MAX_RESPUESTAS_DIA) return true;
    const recientes = await this.prisma.mensajeWhatsApp.findMany({
      where: {
        conversacionId,
        direccion: 'saliente',
        tipo: { not: { startsWith: 'bot_' } },
        creadoEn: { gte: new Date(ahora - pausaMinutos * MINUTO_MS) },
      },
      select: { waId: true, autorId: true },
    });
    if (recientes.length === 0) return false;
    // Al bot de Telegram solo se le escribe desde el panel: lo que no tiene autor es automático.
    if (canal === 'telegram') return recientes.some((r) => r.autorId !== null);
    // Los avisos automáticos no son una persona: tras un recordatorio sí se contesta.
    const avisos = await this.prisma.salidaWhatsApp.count({
      where: { waId: { in: recientes.flatMap((r) => (r.waId ? [r.waId] : [])) } },
    });
    return avisos < recientes.length;
  }

  /** Lo que debe quien escribe, según su número. Los clientes de un revendedor le pagan a él. */
  private async porPagar(
    m: MensajeChat,
    ahora: Date,
  ): Promise<{ nombre: string | null; pendientes: Pendiente[] }> {
    const chat = await this.prisma.conversacionWhatsApp.findUniqueOrThrow({
      where: { id: m.conversacionId },
      select: { cliente: { select: { id: true, nombre: true, estado: true } } },
    });
    const cliente = chat.cliente?.estado === 'activo' ? chat.cliente : null;
    const [credito, propias] = await Promise.all([
      this.creditoDe(m),
      cliente ? this.deCliente(cliente.id, ahora) : [],
    ]);
    return {
      nombre: cliente?.nombre.trim().split(/\s+/)[0] ?? null,
      pendientes: [...credito, ...propias].slice(0, MAX_CONCEPTOS),
    };
  }

  private async deCliente(clienteId: string, ahora: Date): Promise<Pendiente[]> {
    const gestionaNv = { OR: [{ suscripcionId: null }, { suscripcion: { revendedorId: null } }] };
    const [facturas, suscripciones] = await Promise.all([
      this.prisma.factura.findMany({
        where: {
          clienteId,
          estado: 'emitida',
          pagos: { none: { estado: 'en_revision' } },
          ...gestionaNv,
        },
        orderBy: { creadoEn: 'asc' },
        include: { lineas: { take: 1, select: { descripcion: true } } },
      }),
      this.prisma.suscripcion.findMany({
        where: {
          clienteId,
          revendedorId: null,
          cancelarAlVencer: false,
          estado: { in: ['activa', 'en_gracia', 'suspendida', 'vencida'] },
          venceEn: {
            gte: new Date(ahora.getTime() - DIAS_DESPUES * DIA_MS),
            lte: new Date(ahora.getTime() + DIAS_ANTES * DIA_MS),
          },
          facturas: { none: { estado: 'emitida' } },
          plan: { renovable: true, activo: true },
        },
        orderBy: { venceEn: 'asc' },
        include: { plan: { include: INCLUIR_PLAN } },
      }),
    ]);
    return [
      ...facturas.map((f) => ({
        concepto: `${f.lineas[0]?.descripcion ?? 'Factura'}`,
        en: (moneda: Moneda) => this.montoFactura(f, moneda),
      })),
      ...suscripciones.map((s) => ({
        concepto: `${s.plan.servicio.nombre} · ${s.plan.nombre}, ${s.venceEn! > ahora ? 'vence' : 'venció'} el ${fechaLarga(s.venceEn!)}`,
        en: (moneda: Moneda) => this.montoRenovacion(s.plan, s.precioUsd, clienteId, moneda),
      })),
    ];
  }

  /** En su moneda vale el total ya emitido; en otra, lo que costaría hoy. */
  private async montoFactura(f: Factura, moneda: Moneda): Promise<Dec> {
    if (f.moneda === moneda) return f.total;
    return (await this.facturacion.recalcular(this.prisma, f, moneda)).calculo.total;
  }

  private async montoRenovacion(
    plan: PlanCompleto,
    acordadoUsd: Dec | null,
    clienteId: string,
    moneda: Moneda,
  ): Promise<Dec> {
    const c = await this.facturacion.calcular(this.prisma, {
      plan,
      moneda,
      concepto: 'renovacion',
      clienteId,
      precioUnitario: await this.facturacion.precioAcordado(this.prisma, plan, acordadoUsd, moneda),
    });
    return c.total;
  }

  /** La deuda de crédito del revendedor que escribe. */
  private async creditoDe(m: MensajeChat): Promise<Pendiente[]> {
    const revendedorId = m.canal === 'telegram' ? m.revendedorId : await this.porNumero(m.telefono);
    if (!revendedorId) return [];
    const c = await this.prisma.creditoRevendedor.findFirst({
      where: {
        revendedorId,
        estado: { not: 'pagado' },
        revendedor: { recargas: { none: { estado: 'en_revision' } } },
      },
    });
    const deuda = c ? deudaDe(c) : CERO;
    if (!deuda.gt(0)) return [];
    return [
      {
        concepto: 'Tu línea de crédito de revendedor',
        en: async (moneda) =>
          moneda === 'USD' ? deuda : redondear(deuda.mul(await this.tasas.tasaDe(moneda)), moneda),
      },
    ];
  }

  /** Revendedor con ese teléfono, si solo hay uno. */
  private async porNumero(telefono: string): Promise<string | null> {
    const filas = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM revendedores
      WHERE telefono IS NOT NULL AND regexp_replace(telefono, '\\D', '', 'g') = ${telefono}
      LIMIT 2`;
    return filas.length === 1 ? filas[0]!.id : null;
  }

  private async enviar(m: MensajeChat, tipo: string, texto: string): Promise<void> {
    let referencia: string;
    if (m.canal === 'telegram') {
      await this.telegram.escribiendo(m.telefono).catch(() => undefined);
      ({ referencia } = await this.telegram.enviarTexto(m.telefono, texto, undefined, {
        negritas: true,
      }));
    } else if (this.qr.conectado) {
      await this.qr.escribiendo(m.telefono).catch(() => undefined);
      ({ referencia } = await this.qr.enviarTexto(m.telefono, texto));
    } else if (this.canal.listo && this.canal.proveedor !== 'desactivado') {
      ({ referencia } = await this.canal.enviarTexto(m.telefono, texto));
    } else {
      return;
    }
    const ahora = new Date();
    const waId = referencia.slice(0, 160);
    await this.prisma.$transaction([
      // upsert: el aviso del propio envío puede llegar antes desde el teléfono vinculado.
      this.prisma.mensajeWhatsApp.upsert({
        where: { waId },
        create: {
          conversacionId: m.conversacionId,
          direccion: 'saliente',
          texto,
          tipo,
          waId,
          estado: 'enviado',
          creadoEn: ahora,
        },
        update: { tipo },
      }),
      // Sigue sin leer: el equipo tiene que ver que alguien quiere pagar.
      this.prisma.conversacionWhatsApp.update({
        where: { id: m.conversacionId },
        data: { ultimoMensajeEn: ahora },
      }),
    ]);
  }
}
