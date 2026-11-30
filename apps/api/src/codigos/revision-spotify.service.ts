import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { AccionSpotify, Prisma, PrismaClient, RevisionSpotify } from '@nv/db';
import {
  type AccionSpotifyEntrada,
  type AccionSpotifyPublica,
  DOMINIO_SPOTIFY_PREDETERMINADO,
  type DiagnosticoSpotify,
  type EstadoAccionSpotify,
  type EstadoRevisionSpotify,
  type PegarSesionSpotifyEntrada,
  type ProxySpotifyEntrada,
  type ProxySpotifyPublico,
  type PruebaProxySpotify,
  type RevisarSpotifyEntrada,
  type RevisionSpotifyPublica,
  type SalidaRobot,
  type SituacionSpotify,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp } from '../comun/errores.js';
import { iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { encolarAvisoDatos } from '../cuentas/aviso-datos.js';
import { contextoClave, contextoUsuario, dia } from '../cuentas/cuentas.service.js';
import { contextoClaveBuzon, contextoUsuarioBuzon } from './codigos.service.js';
import { textoDeHtml } from './extraer.js';
import {
  codigoSpotify,
  esCorreoCodigoSpotify,
  fechaAplicable,
  leerCuentaSpotify,
} from './leer-spotify.js';
import { comandoTunel, conSalida, esSalida } from '../robot/salida-robot.js';
import { CaptchasSpotify } from './captcha-spotify.js';
import { LectorImap } from './lector-imap.js';
import { ErrorSpotify, leerProxy, RobotSpotify } from './robot-spotify.js';

const ctxSesion = (cuentaId: string) => `spotify:${cuentaId}:sesion`;
const ctxClaveNueva = (accionId: string) => `spotify:${accionId}:clave_nueva`;
/** Estados de una revisión o acción que todavía no terminó. */
const ACTIVOS_REVISION = ['en_cola', 'revisando', 'captcha'];
const ACTIVOS_ACCION = ['en_cola', 'haciendo', 'captcha'];

const NOMBRE_ACCION: Record<AccionSpotifyPublica['tipo'], string> = {
  cerrar_sesiones: 'Cerrar sesión en todos los dispositivos',
  quitar_apps: 'Desconectar apps',
  cambiar_clave: 'Cambiar contraseña',
};
const CTX_PROXY = 'spotify:proxy';

/** «gw.dataimpulse.com:10000 · usu•••»: sirve para reconocerlo sin mostrar la clave. */
function pistaProxy(texto: string): string {
  const u = leerProxy(texto);
  if (!u) return 'proxy';
  const usuario = u.usuario ? ` · ${u.usuario.slice(0, 3)}•••` : '';
  return `${u.host}${usuario}`.slice(0, 160);
}

/** Dominio de las cuentas principales propias (se puede cambiar con DOMINIO_SPOTIFY). */
export const dominioSpotify = () =>
  (process.env['DOMINIO_SPOTIFY'] || DOMINIO_SPOTIFY_PREDETERMINADO)
    .trim()
    .toLowerCase()
    .replace(/^@/, '');

const esSpotify = { nombre: { contains: 'spotify', mode: 'insensitive' } } as const;

/**
 * Revisión de las cuentas Spotify principales (las del dominio propio): el robot
 * entra con el código que llega al correo y lee el vencimiento, si el pago falló
 * y los cupos del plan. Solo corre cuando alguien del equipo lo pide.
 * Si Spotify muestra la cuenta al día, actualiza la fecha de vencimiento de la
 * cuenta en la web (solo ese dato). Con pago fallido, pausa o caída no cambia nada.
 */
@Injectable()
export class RevisionSpotifyService implements OnModuleInit {
  private readonly log = new Logger('RevisionSpotify');
  private corriendo = false;
  private haciendo = false;
  /** Pausa al azar entre una cuenta y la siguiente (ms), para no parecer un robot. */
  pausaEntreCuentas: [number, number] = [60_000, 120_000];

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(LectorImap) private readonly lector: LectorImap,
    @Inject(RobotSpotify) private readonly robot: RobotSpotify,
    @Inject(CaptchasSpotify) private readonly captchas: CaptchasSpotify,
  ) {}

  /**
   * Proxy y país que usa el robot: el guardado en el panel manda; si no hay, los del
   * .env del servidor. Nunca sale de aquí la clave hacia el panel ni a los registros.
   */
  private async entornoProxy(): Promise<NodeJS.ProcessEnv> {
    return conSalida(await this.entornoBase(), await this.salida());
  }

  /** Por dónde sale el robot de Spotify (Gestión automática): proxy, tu internet o servidor. */
  private async salida(): Promise<SalidaRobot> {
    const c = await this.prisma.configRobot.findUnique({ where: { plataforma: 'spotify' } });
    return esSalida(c?.salida);
  }

  async guardarSalida(
    auth: ContextoAuth,
    salida: SalidaRobot,
    cliente: InfoCliente,
  ): Promise<ProxySpotifyPublico> {
    await this.prisma.configRobot.upsert({
      where: { plataforma: 'spotify' },
      create: { plataforma: 'spotify', salida, actualizadoPorId: auth.usuario.id },
      update: { salida, actualizadoPorId: auth.usuario.id },
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'robot.salida_guardada',
      entidad: 'config_robot',
      entidadId: 'spotify',
      despues: { salida },
      cliente,
    });
    return this.verProxy();
  }

  private async entornoBase(): Promise<NodeJS.ProcessEnv> {
    const c = await this.prisma.configSpotify.findUnique({ where: { id: 1 } });
    if (!c) return process.env;
    let proxy: string;
    try {
      proxy = this.cifrador.descifrar(c.proxyCifrado, CTX_PROXY);
    } catch {
      return process.env;
    }
    return { SPOTIFY_PROXY: proxy, SPOTIFY_PROXY_PAIS: c.pais ?? '' };
  }

  /** Lo que el panel ve del proxy (sin la clave). */
  async verProxy(): Promise<ProxySpotifyPublico> {
    const [c, salida] = await Promise.all([
      this.prisma.configSpotify.findUnique({ where: { id: 1 } }),
      this.salida(),
    ]);
    if (c) {
      return {
        origen: 'panel',
        pista: c.pista,
        pais: c.pais,
        actualizadoEn: iso(c.actualizadoEn),
        salida,
        comandoTunel: comandoTunel(),
      };
    }
    const env = process.env['SPOTIFY_PROXY']?.trim();
    return env
      ? {
          origen: 'servidor',
          pista: pistaProxy(env),
          pais: process.env['SPOTIFY_PROXY_PAIS']?.trim().toLowerCase() || null,
          actualizadoEn: null,
          salida,
          comandoTunel: comandoTunel(),
        }
      : {
          origen: null,
          pista: null,
          pais: null,
          actualizadoEn: null,
          salida,
          comandoTunel: comandoTunel(),
        };
  }

  /** Guarda (cifrado) el proxy y su país. Sin dirección nueva se conserva la guardada. */
  async guardarProxy(
    auth: ContextoAuth,
    e: ProxySpotifyEntrada,
    cliente: InfoCliente,
  ): Promise<ProxySpotifyPublico> {
    const actual = await this.prisma.configSpotify.findUnique({ where: { id: 1 } });
    const nuevo = e.proxy?.trim();
    if (!nuevo && !actual) {
      throw new ErrorApp(409, 'PROXY_REQUERIDO', 'Pega la dirección del proxy.');
    }
    if (nuevo && !leerProxy(nuevo)) {
      throw new ErrorApp(
        409,
        'PROXY_INVALIDO',
        'No se entiende la dirección. Usa http://usuario:clave@host:puerto o host:puerto:usuario:clave.',
      );
    }
    const pais = e.pais === undefined ? (actual?.pais ?? null) : e.pais || null;
    const datos = {
      ...(nuevo
        ? { proxyCifrado: this.cifrador.cifrar(nuevo, CTX_PROXY), pista: pistaProxy(nuevo) }
        : {}),
      pais,
      actualizadoPorId: auth.usuario.id,
    };
    await this.prisma.configSpotify.upsert({
      where: { id: 1 },
      create: {
        id: 1,
        proxyCifrado: '',
        pista: '',
        ...datos,
      } as Prisma.ConfigSpotifyUncheckedCreateInput,
      update: datos,
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'spotify.proxy_guardado',
      entidad: 'config_spotify',
      entidadId: '1',
      despues: { direccionNueva: Boolean(nuevo), pais },
      cliente,
    });
    return this.verProxy();
  }

  /** Quita el proxy guardado en el panel (vuelve al del .env, si hay). */
  async quitarProxy(auth: ContextoAuth, cliente: InfoCliente): Promise<ProxySpotifyPublico> {
    const { count } = await this.prisma.configSpotify.deleteMany({ where: { id: 1 } });
    if (count) {
      await this.auditoria.registrar({
        actorId: auth.usuario.id,
        accion: 'spotify.proxy_quitado',
        entidad: 'config_spotify',
        entidadId: '1',
        cliente,
      });
    }
    return this.verProxy();
  }

  /** Sale por el proxy y dice con qué IP y país se ve, sin entrar a Spotify. */
  async probarProxy(): Promise<PruebaProxySpotify> {
    try {
      const r = await this.robot.probarProxy(await this.entornoProxy());
      return { ok: true, ip: r.ip, pais: r.pais, error: null };
    } catch (err) {
      const mensaje = err instanceof ErrorSpotify ? err.message : 'No se pudo salir por el proxy.';
      return { ok: false, ip: null, pais: null, error: mensaje };
    }
  }

  /** Si el servidor se reinició a mitad de una revisión, esas cuentas quedan con aviso. */
  async onModuleInit() {
    await this.prisma.revisionSpotify
      .updateMany({
        where: { estado: { in: ACTIVOS_REVISION } },
        data: {
          estado: 'error',
          ultimoError: 'Se reinició el servidor. Vuelve a pedir la revisión.',
        },
      })
      .catch(() => undefined);
    await this.prisma.accionSpotify
      .updateMany({
        where: { estado: { in: ACTIVOS_ACCION } },
        data: { estado: 'error', resultado: 'Se reinició el servidor. Vuelve a pedirla.' },
      })
      .catch(() => undefined);
  }

  /** Cuentas Spotify del dominio propio (no retiradas), con el correo descifrado. */
  private async cuentasDelDominio() {
    const dominio = `@${dominioSpotify()}`;
    const filas = await this.prisma.cuentaServicio.findMany({
      where: { servicio: esSpotify, estado: { not: 'retirada' } },
      select: {
        id: true,
        usuarioCifrado: true,
        pista: true,
        estado: true,
        facturaEn: true,
        servicio: { select: { nombre: true } },
        revisionSpotify: true,
        accionesSpotify: { orderBy: { creadoEn: 'desc' }, take: 1 },
      },
      orderBy: [{ facturaEn: { sort: 'asc', nulls: 'last' } }, { creadoEn: 'asc' }],
    });
    return filas
      .map((f) => {
        let correo = '';
        try {
          correo = this.cifrador
            .descifrar(f.usuarioCifrado, contextoUsuario(f.id))
            .trim()
            .toLowerCase();
        } catch {
          correo = '';
        }
        return { ...f, correo };
      })
      .filter((f) => f.correo.endsWith(dominio));
  }

  private publica(
    f: Awaited<ReturnType<RevisionSpotifyService['cuentasDelDominio']>>[number],
  ): RevisionSpotifyPublica {
    const r = f.revisionSpotify;
    return {
      cuentaId: f.id,
      pista: f.pista,
      servicio: f.servicio.nombre,
      estadoCuenta: f.estado,
      facturaEn: dia(f.facturaEn),
      conSesion: !!r?.sesionCifrada,
      accion: f.accionesSpotify[0] ? accionPublica(f.accionesSpotify[0]) : null,
      revision: r
        ? {
            estado: r.estado as EstadoRevisionSpotify,
            situacion: (r.situacion as SituacionSpotify | null) ?? null,
            plan: r.plan,
            vencimiento: dia(r.vencimiento),
            cuposUsados: r.cuposUsados,
            cuposTotal: r.cuposTotal,
            fechaAnterior: dia(r.fechaAnterior),
            fechaAplicada: r.fechaAplicada,
            ultimoError: r.ultimoError,
            diagnostico: (r.diagnostico as DiagnosticoSpotify | null) ?? null,
            revisadaEn: iso(r.revisadaEn),
          }
        : null,
    };
  }

  async listar(): Promise<{
    dominio: string;
    corriendo: boolean;
    cuentas: RevisionSpotifyPublica[];
  }> {
    const cuentas = await this.cuentasDelDominio();
    return {
      dominio: dominioSpotify(),
      corriendo: this.corriendo,
      cuentas: cuentas.map((c) => this.publica(c)),
    };
  }

  /** Pone en cola las cuentas pedidas (o todas las del dominio) y empieza en segundo plano. */
  async revisar(auth: ContextoAuth, e: RevisarSpotifyEntrada, cliente: InfoCliente) {
    const todas = await this.cuentasDelDominio();
    const pedidas = e.cuentaIds?.length ? todas.filter((c) => e.cuentaIds!.includes(c.id)) : todas;
    const nuevas = pedidas.filter(
      (c) =>
        !ACTIVOS_REVISION.includes(c.revisionSpotify?.estado ?? '') &&
        !ACTIVOS_ACCION.includes(c.accionesSpotify[0]?.estado ?? ''),
    );
    for (const c of nuevas) {
      await this.prisma.revisionSpotify.upsert({
        where: { cuentaId: c.id },
        create: { cuentaId: c.id, estado: 'en_cola', pedidaPorId: auth.usuario.id },
        update: { estado: 'en_cola', ultimoError: null, pedidaPorId: auth.usuario.id },
      });
    }
    if (nuevas.length) {
      await this.auditoria.registrar({
        actorId: auth.usuario.id,
        accion: 'spotify.revision_pedida',
        entidad: 'cuenta_servicio',
        despues: { cuentas: nuevas.length },
        cliente,
      });
      void this.procesar();
    }
    return this.listar();
  }

  /**
   * Guarda (cifrada) la sesión de una cuenta copiada del navegador de quien ya entró.
   * Así el robot entra directo a la cuenta, sin pedir código ni pasar por el captcha
   * que Spotify pone a los inicios de sesión desde servidores.
   */
  async pegarSesion(
    auth: ContextoAuth,
    cuentaId: string,
    e: PegarSesionSpotifyEntrada,
    cliente: InfoCliente,
  ) {
    const cuenta = (await this.cuentasDelDominio()).find((c) => c.id === cuentaId);
    if (!cuenta) {
      throw new ErrorApp(
        404,
        'CUENTA_NO_ENCONTRADA',
        `Esa cuenta no es una Spotify con correo @${dominioSpotify()}.`,
      );
    }
    const actual = cuenta.revisionSpotify;
    if (actual && ACTIVOS_REVISION.includes(actual.estado)) {
      throw new ErrorApp(
        409,
        'REVISION_EN_CURSO',
        'Esa cuenta se está revisando. Espera a que termine.',
      );
    }
    const unAnio = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
    const estado = {
      cookies: ['.spotify.com', 'accounts.spotify.com'].map((domain) => ({
        name: 'sp_dc',
        value: e.spDc,
        domain,
        path: '/',
        expires: unAnio,
        httpOnly: true,
        secure: true,
        sameSite: 'None' as const,
      })),
      origins: [],
    };
    const sesionCifrada = this.cifrador.cifrar(JSON.stringify(estado), ctxSesion(cuentaId));
    await this.prisma.revisionSpotify.upsert({
      where: { cuentaId },
      create: { cuentaId, estado: 'pendiente', sesionCifrada },
      update: {
        sesionCifrada,
        ...(actual?.estado === 'error' ? { estado: 'pendiente', ultimoError: null } : {}),
      },
    });
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'spotify.sesion_pegada',
      entidad: 'cuenta_servicio',
      entidadId: cuentaId,
      cliente,
    });
    return this.listar();
  }

  /**
   * Pide una acción del robot dentro de la cuenta: cerrar sesión en todos los
   * dispositivos, quitar las apps conectadas o cambiar la contraseña. Corre en
   * segundo plano; si Spotify pide captcha, se resuelve desde el panel.
   */
  async accionar(
    auth: ContextoAuth,
    cuentaId: string,
    e: AccionSpotifyEntrada,
    cliente: InfoCliente,
  ) {
    const cuenta = (await this.cuentasDelDominio()).find((c) => c.id === cuentaId);
    if (!cuenta) {
      throw new ErrorApp(
        404,
        'CUENTA_NO_ENCONTRADA',
        `Esa cuenta no es una Spotify con correo @${dominioSpotify()}.`,
      );
    }
    if (
      ACTIVOS_REVISION.includes(cuenta.revisionSpotify?.estado ?? '') ||
      ACTIVOS_ACCION.includes(cuenta.accionesSpotify[0]?.estado ?? '')
    ) {
      throw new ErrorApp(
        409,
        'CUENTA_OCUPADA',
        'El robot ya está trabajando en esa cuenta. Espera a que termine.',
      );
    }
    const accion = await this.prisma.accionSpotify.create({
      data: { cuentaId, tipo: e.tipo, estado: 'en_cola', pedidaPorId: auth.usuario.id },
    });
    if (e.tipo === 'cambiar_clave' && e.claveNueva) {
      await this.prisma.accionSpotify.update({
        where: { id: accion.id },
        data: { claveNuevaCifrada: this.cifrador.cifrar(e.claveNueva, ctxClaveNueva(accion.id)) },
      });
    }
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'spotify.accion_pedida',
      entidad: 'cuenta_servicio',
      entidadId: cuentaId,
      // Solo qué se pidió, nunca la clave.
      despues: { tipo: e.tipo },
      cliente,
    });
    void this.procesarAcciones();
    return this.listar();
  }

  /**
   * Un cambio de clave que se envió pero Spotify no confirmó: si la clave nueva sí
   * sirve, se pasa a la cuenta (y se avisa a sus clientes, como al editarla).
   */
  async aplicarClaveNueva(auth: ContextoAuth, accionId: string, cliente: InfoCliente) {
    const a = await this.prisma.accionSpotify.findUnique({ where: { id: accionId } });
    if (!a || a.tipo !== 'cambiar_clave' || !a.claveNuevaCifrada || a.estado !== 'error') {
      throw new ErrorApp(
        404,
        'SIN_CLAVE_PENDIENTE',
        'No hay una clave nueva pendiente en esa acción.',
      );
    }
    const clave = this.cifrador.descifrar(a.claveNuevaCifrada, ctxClaveNueva(a.id));
    await this.guardarClave(
      a,
      clave,
      auth.usuario.id,
      'Se usó la clave nueva en la cuenta.',
      cliente,
    );
    return this.listar();
  }

  /** Pasa la clave nueva a la cuenta, avisa a sus clientes y cierra la acción. */
  private async guardarClave(
    a: AccionSpotify,
    clave: string,
    actorId: string | null,
    resultado: string,
    cliente?: InfoCliente,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.cuentaServicio.update({
        where: { id: a.cuentaId },
        data: { claveCifrada: this.cifrador.cifrar(clave, contextoClave(a.cuentaId)) },
      });
      // Igual que al editar la cuenta: quienes la usan reciben el aviso (sin la clave).
      await encolarAvisoDatos(tx, a.cuentaId, null, ['clave']);
      await tx.accionSpotify.update({
        where: { id: a.id },
        data: { estado: 'lista', resultado, claveNuevaCifrada: null },
      });
      await this.auditoria.registrar(
        {
          actorId,
          accion: 'cuenta_servicio.clave_spotify',
          entidad: 'cuenta_servicio',
          entidadId: a.cuentaId,
          despues: { cambios: ['clave'], accionId: a.id },
          ...(cliente ? { cliente } : {}),
        },
        tx,
      );
    });
  }

  /** Hace las acciones en cola, una a la vez. */
  private async procesarAcciones() {
    if (this.haciendo) return;
    this.haciendo = true;
    try {
      for (;;) {
        const sig = await this.prisma.accionSpotify.findFirst({
          where: { estado: 'en_cola' },
          orderBy: { creadoEn: 'asc' },
        });
        if (!sig) break;
        await this.hacerAccion(sig).catch((err) => {
          this.log.warn(`Acción de Spotify falló: ${(err as Error)?.name ?? 'error'}`);
        });
      }
    } finally {
      this.haciendo = false;
    }
  }

  private async hacerAccion(a: AccionSpotify) {
    const marcar = (estado: EstadoAccionSpotify, extra: Prisma.AccionSpotifyUpdateInput = {}) =>
      this.prisma.accionSpotify.update({ where: { id: a.id }, data: { estado, ...extra } });
    await marcar('haciendo');
    const cuenta = await this.prisma.cuentaServicio.findUnique({
      where: { id: a.cuentaId },
      select: { id: true, usuarioCifrado: true, claveCifrada: true, revisionSpotify: true },
    });
    if (!cuenta) return;
    const correo = this.cifrador
      .descifrar(cuenta.usuarioCifrado, contextoUsuario(cuenta.id))
      .trim()
      .toLowerCase();
    let sesion: string | null = null;
    try {
      sesion = cuenta.revisionSpotify?.sesionCifrada
        ? this.cifrador.descifrar(cuenta.revisionSpotify.sesionCifrada, ctxSesion(cuenta.id))
        : null;
    } catch {
      sesion = null;
    }
    const claveNueva =
      a.tipo === 'cambiar_clave' && a.claveNuevaCifrada
        ? this.cifrador.descifrar(a.claveNuevaCifrada, ctxClaveNueva(a.id))
        : null;
    if (a.tipo === 'cambiar_clave' && !claveNueva) {
      await marcar('error', { resultado: 'Falta la contraseña nueva.' });
      return;
    }
    try {
      const r = await this.robot.accion(
        {
          correo,
          sesion,
          pedirCodigo: (desde) => this.buscarCodigo(correo, desde),
          entorno: await this.entornoProxy(),
          resolverCaptcha: (page) =>
            this.esperarCaptcha(cuenta.id, a.pedidaPorId, page, (esperando) =>
              marcar(esperando ? 'captcha' : 'haciendo'),
            ),
        },
        a.tipo === 'cambiar_clave'
          ? {
              tipo: 'cambiar_clave',
              claveActual: this.cifrador.descifrar(cuenta.claveCifrada, contextoClave(cuenta.id)),
              claveNueva: claveNueva!,
            }
          : { tipo: a.tipo as 'cerrar_sesiones' | 'quitar_apps' },
      );
      // La sesión del robot: nueva si sigue sirviendo; tras cerrar sesiones ya no sirve.
      await this.prisma.revisionSpotify.upsert({
        where: { cuentaId: cuenta.id },
        create: {
          cuentaId: cuenta.id,
          estado: 'pendiente',
          sesionCifrada: r.sesion ? this.cifrador.cifrar(r.sesion, ctxSesion(cuenta.id)) : null,
        },
        update: {
          sesionCifrada: r.sesion ? this.cifrador.cifrar(r.sesion, ctxSesion(cuenta.id)) : null,
        },
      });
      const diagnostico = r.diagnostico as unknown as Prisma.InputJsonValue;
      if (a.tipo === 'cambiar_clave' && r.confirmada) {
        await marcar('haciendo', { diagnostico });
        await this.guardarClave(a, claveNueva!, a.pedidaPorId, r.mensaje);
      } else if (r.confirmada) {
        await marcar('lista', { resultado: r.mensaje, diagnostico });
      } else {
        // Sin confirmar: no se da por hecha. La clave nueva queda guardada aparte.
        await marcar('error', {
          resultado:
            a.tipo === 'cambiar_clave'
              ? `${r.mensaje} Prueba entrar con la clave nueva; si sirve, toca «Usar la clave nueva».`
              : r.mensaje,
          diagnostico,
        });
      }
      await this.auditoria
        .registrar({
          actorId: a.pedidaPorId,
          accion: r.confirmada ? 'spotify.accion_hecha' : 'spotify.accion_sin_confirmar',
          entidad: 'cuenta_servicio',
          entidadId: cuenta.id,
          despues: { tipo: a.tipo },
        })
        .catch(() => undefined);
    } catch (err) {
      const e = err instanceof ErrorSpotify ? err : null;
      // Si falló antes de enviar la clave, Spotify no la cambió: no se guarda.
      await marcar('error', {
        resultado: (
          e?.message ?? `No se pudo: ${NOMBRE_ACCION[a.tipo as AccionSpotifyPublica['tipo']]}.`
        ).slice(0, 300),
        diagnostico: (e?.diagnostico ?? undefined) as Prisma.InputJsonValue | undefined,
        claveNuevaCifrada: null,
      });
      if (e && e.motivo !== 'LECTURA' && e.motivo !== 'NAVEGADOR' && e.motivo !== 'ACCION') {
        await this.prisma.revisionSpotify
          .update({ where: { cuentaId: cuenta.id }, data: { sesionCifrada: null } })
          .catch(() => undefined);
      }
    }
  }

  /** Revisa las cuentas en cola, una a la vez, con una pausa al azar entre cada una. */
  private async procesar() {
    if (this.corriendo) return;
    this.corriendo = true;
    try {
      let primera = true;
      for (;;) {
        const sig = await this.prisma.revisionSpotify.findFirst({
          where: { estado: 'en_cola' },
          orderBy: { actualizadoEn: 'asc' },
        });
        if (!sig) break;
        if (!primera) {
          const [min, max] = this.pausaEntreCuentas;
          await new Promise((r) => setTimeout(r, Math.round(min + Math.random() * (max - min))));
        }
        primera = false;
        await this.revisarUna(sig).catch((err) => {
          this.log.warn(`Revisión de Spotify falló: ${(err as Error)?.name ?? 'error'}`);
        });
      }
    } finally {
      this.corriendo = false;
    }
  }

  private async revisarUna(r: RevisionSpotify) {
    await this.prisma.revisionSpotify.update({
      where: { cuentaId: r.cuentaId },
      data: { estado: 'revisando' },
    });
    const cuenta = await this.prisma.cuentaServicio.findUnique({
      where: { id: r.cuentaId },
      select: { id: true, usuarioCifrado: true, facturaEn: true },
    });
    if (!cuenta) return;
    const correo = this.cifrador
      .descifrar(cuenta.usuarioCifrado, contextoUsuario(cuenta.id))
      .trim()
      .toLowerCase();
    let sesion: string | null = null;
    try {
      sesion = r.sesionCifrada
        ? this.cifrador.descifrar(r.sesionCifrada, ctxSesion(cuenta.id))
        : null;
    } catch {
      sesion = null;
    }

    try {
      const paginas = await this.robot.revisar({
        correo,
        sesion,
        pedirCodigo: (desde) => this.buscarCodigo(correo, desde),
        entorno: await this.entornoProxy(),
        resolverCaptcha: (page) => this.esperarCaptcha(cuenta.id, r.pedidaPorId, page),
      });
      const l = leerCuentaSpotify(
        paginas.textoCuenta,
        paginas.textoFamilia,
        paginas.miembrosContados,
      );
      const aplicar = fechaAplicable(l) && dia(cuenta.facturaEn) !== l.vencimiento;
      const datos: Prisma.RevisionSpotifyUpdateInput = {
        estado: 'lista',
        situacion: l.situacion,
        plan: l.plan,
        vencimiento: l.vencimiento ? new Date(`${l.vencimiento}T00:00:00.000Z`) : null,
        cuposUsados: l.cuposUsados,
        cuposTotal: l.cuposTotal,
        fechaAplicada: aplicar,
        fechaAnterior: aplicar ? cuenta.facturaEn : null,
        ultimoError:
          l.situacion === 'desconocida'
            ? 'Entró, pero no se reconoció el plan. Revisa el detalle.'
            : l.vencimiento
              ? null
              : 'Entró, pero no se encontró la fecha de vencimiento.',
        diagnostico: paginas.diagnostico as unknown as Prisma.InputJsonValue,
        sesionCifrada: this.cifrador.cifrar(paginas.sesion, ctxSesion(cuenta.id)),
        revisadaEn: new Date(),
      };
      await this.prisma.$transaction(async (tx) => {
        if (aplicar) {
          await tx.cuentaServicio.update({
            where: { id: cuenta.id },
            data: { facturaEn: new Date(`${l.vencimiento}T00:00:00.000Z`) },
          });
          await this.auditoria.registrar(
            {
              actorId: r.pedidaPorId,
              accion: 'cuenta.vencimiento_spotify',
              entidad: 'cuenta_servicio',
              entidadId: cuenta.id,
              antes: { facturaEn: dia(cuenta.facturaEn) },
              despues: { facturaEn: l.vencimiento },
            },
            tx,
          );
        }
        await tx.revisionSpotify.update({ where: { cuentaId: cuenta.id }, data: datos });
      });
    } catch (err) {
      const e = err instanceof ErrorSpotify ? err : null;
      const mensaje =
        sesion && (e?.motivo === 'CAPTCHA' || e?.motivo === 'SIN_CODIGO' || e?.motivo === 'ENTRADA')
          ? 'La sesión guardada ya no sirve y Spotify no dejó entrar desde el servidor. Vuelve a pegar la sesión.'
          : (e?.message ?? 'No se pudo revisar la cuenta.');
      await this.prisma.revisionSpotify.update({
        where: { cuentaId: cuenta.id },
        data: {
          estado: 'error',
          ultimoError: mensaje.slice(0, 300),
          diagnostico: (e?.diagnostico ?? undefined) as Prisma.InputJsonValue | undefined,
          revisadaEn: new Date(),
          // Si Spotify no dejó entrar, la sesión guardada ya no sirve.
          ...(e && e.motivo !== 'LECTURA' && e.motivo !== 'NAVEGADOR'
            ? { sesionCifrada: null }
            : {}),
        },
      });
      // Ante un captcha no se intenta entrar con código a las demás: insistir provoca
      // bloqueos. Las que tienen sesión guardada siguen, porque no pasan por el inicio de sesión.
      if (e?.motivo === 'CAPTCHA') {
        await this.prisma.revisionSpotify.updateMany({
          where: { estado: 'en_cola', sesionCifrada: null },
          data: {
            estado: 'error',
            ultimoError: 'No se revisó: Spotify pidió un captcha en otra cuenta. Prueba más tarde.',
          },
        });
      }
    }
  }

  /**
   * Spotify pidió un captcha: la cuenta queda «captcha» y el panel muestra lo que ve
   * el robot para que alguien lo resuelva. Al resolverse sigue la revisión.
   */
  private async esperarCaptcha(
    cuentaId: string,
    pedidaPorId: string | null,
    page: Parameters<CaptchasSpotify['esperar']>[1],
    marcar: (esperando: boolean) => Promise<unknown> = (esperando) =>
      this.prisma.revisionSpotify.update({
        where: { cuentaId },
        data: esperando ? { estado: 'captcha', ultimoError: null } : { estado: 'revisando' },
      }),
  ): Promise<boolean> {
    await marcar(true);
    const ok = await this.captchas.esperar(cuentaId, page);
    await marcar(false);
    await this.auditoria
      .registrar({
        actorId: pedidaPorId,
        accion: ok ? 'spotify.captcha_resuelto' : 'spotify.captcha_sin_resolver',
        entidad: 'cuenta_servicio',
        entidadId: cuentaId,
      })
      .catch(() => undefined);
    return ok;
  }

  /** Último código de Spotify enviado a `correo` desde `desde`, en cualquier buzón activo. */
  private async buscarCodigo(correo: string, desde: Date): Promise<string | null> {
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
          if (!esCorreoCodigoSpotify(c.de, c.asunto)) continue;
          const plano = c.texto?.trim() ? c.texto : c.html ? textoDeHtml(c.html) : '';
          const codigo = codigoSpotify(c.asunto, plano);
          if (codigo) hallados.push({ fecha: c.fecha, codigo });
        }
      }),
    );
    hallados.sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
    return hallados[0]?.codigo ?? null;
  }
}

function accionPublica(a: AccionSpotify): AccionSpotifyPublica {
  return {
    id: a.id,
    tipo: a.tipo as AccionSpotifyPublica['tipo'],
    estado: a.estado as EstadoAccionSpotify,
    resultado: a.resultado,
    claveSinConfirmar: a.tipo === 'cambiar_clave' && a.estado === 'error' && !!a.claveNuevaCifrada,
    diagnostico: (a.diagnostico as DiagnosticoSpotify | null) ?? null,
    creadoEn: a.creadoEn.toISOString(),
    actualizadoEn: a.actualizadoEn.toISOString(),
  };
}
