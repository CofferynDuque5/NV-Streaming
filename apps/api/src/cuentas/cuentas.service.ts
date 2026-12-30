import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@nv/db';
import type {
  CredencialesCuenta,
  CrearCuentaEntrada,
  CuentaServicioDetalle,
  CuentaServicioResumen,
  DestinoMover,
  EditarCuentaEntrada,
  EditarPerfilEntrada,
  EntregaWebServicio,
  EstadoSuscripcion,
  LiberarPerfilEntrada,
  ListarCuentasEntrada,
  MarcarAptosEntrada,
  MoverPerfilEntrada,
  PaginaCuentas,
  PerfilCuentaPublico,
  PerfilPorReponer,
  PlataformaCuentas,
  ReponerPerfilEntrada,
  ResultadoReposicion,
  SuscripcionAsignable,
} from '@nv/shared';
import {
  esCuentaIndividual,
  esTitular,
  MAX_PERFILES_CUENTA,
  tienePermiso,
  tipoPlataforma,
  urlMedio,
} from '@nv/shared';
import { fechaCaracas, inicioDiaCaracas } from '../automatizaciones/horario.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { type CambioAcceso, encolarAvisoDatos } from './aviso-datos.js';
import { entregaWeb } from './stock-cuentas.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { dec2, esUnicoDuplicado, iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { LimitesService } from '../limites/limites.service.js';

type Tx = Prisma.TransactionClient;

/** Cuántas veces por hora una persona puede ver credenciales (frena la extracción masiva). */
export const LIMITE_REVELAR_CUENTA = { maximo: 30, ventanaSegundos: 3600 };

/** El límite de ver datos de cuentas no aplica al rol admin (regla de Valeryn, 24-12-2026). */
export const sinLimiteRevelar = (auth: ContextoAuth) => auth.usuario.rol === 'admin';

/** Suscripciones que ya no usan su perfil: conviene liberarlo. */
const TERMINADAS: readonly EstadoSuscripcion[] = ['vencida', 'cancelada'];

/** Días completos desde la caída (0 si no hay fecha). */
function diasPerdidos(caidaEn: Date | null, ahora: Date): number {
  return caidaEn ? Math.max(0, Math.floor((ahora.getTime() - caidaEn.getTime()) / 86_400_000)) : 0;
}

export const CONTEXTO_HUELLA_USUARIO = 'cuenta:usuario';
export const contextoUsuario = (id: string) => `cuenta:${id}:usuario`;
export const contextoClave = (id: string) => `cuenta:${id}:clave`;
export const contextoPin = (perfilId: string) => `perfil:${perfilId}:pin`;
export const contextoMiembro = (perfilId: string) => `perfil:${perfilId}:miembro`;
export const contextoClaveMiembro = (perfilId: string) => `perfil:${perfilId}:clave_miembro`;

/** Correo o usuario tal como se compara: sin espacios y en minúsculas. */
export const normalizarUsuario = (u: string) => u.trim().toLowerCase();
/** Texto de la huella propia que llevan las cuentas repetidas que trae el Gestor. */
export const huellaRepetidaGestor = (usuario: string, origenId: string) =>
  `${usuario}\u0000gestor:${origenId}`;

/** «ma•••@gmail.com» o «ma•••»: basta para reconocerla sin mostrar el correo. */
export function pistaUsuario(usuario: string): string {
  const u = usuario.trim();
  const arroba = u.lastIndexOf('@');
  const local = arroba > 0 ? u.slice(0, arroba) : u;
  const inicio = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));
  return arroba > 0 ? `${inicio}•••${u.slice(arroba)}` : `${inicio}•••`;
}

const nombrePerfil = (modo: 'perfiles' | 'completa', numero: number) =>
  modo === 'completa' ? 'Cuenta individual' : `Perfil ${numero}`;

const INCLUIR_RESUMEN = {
  servicio: { select: { id: true, nombre: true } },
  perfiles: { select: { estado: true } },
} as const satisfies Prisma.CuentaServicioInclude;

const INCLUIR_DETALLE = {
  servicio: { select: { id: true, nombre: true } },
  creadoPor: { select: { id: true, nombre: true } },
  perfiles: {
    orderBy: { numero: 'asc' },
    include: {
      suscripcion: {
        select: {
          id: true,
          estado: true,
          venceEn: true,
          cliente: { select: { id: true, nombre: true, responsable: true } },
          plan: {
            select: {
              id: true,
              nombre: true,
              precioUsd: true,
              duracionCantidad: true,
              duracionUnidad: true,
            },
          },
        },
      },
    },
  },
} as const satisfies Prisma.CuentaServicioInclude;

/** Precio del plan llevado a un mes (30 días si el plan va por días). */
function precioMensual(p: {
  precioUsd: Prisma.Decimal;
  duracionCantidad: number;
  duracionUnidad: 'dia' | 'mes';
}): string {
  const meses =
    p.duracionUnidad === 'mes' ? p.duracionCantidad : Math.max(p.duracionCantidad, 1) / 30;
  return (Number(p.precioUsd) / Math.max(meses, 1 / 30)).toFixed(2);
}

type FilaResumen = Prisma.CuentaServicioGetPayload<{ include: typeof INCLUIR_RESUMEN }>;
type FilaDetalle = Prisma.CuentaServicioGetPayload<{ include: typeof INCLUIR_DETALLE }>;

function resumen(c: FilaResumen | FilaDetalle): CuentaServicioResumen {
  const cuenta = (e: string) => c.perfiles.filter((p) => p.estado === e).length;
  return {
    id: c.id,
    servicio: c.servicio,
    pista: c.pista,
    modo: c.modo,
    estado: c.estado,
    plan: c.plan,
    pais: c.pais,
    costoUsd: dec2(c.costoUsd),
    cicloMeses: c.cicloMeses,
    facturaEn: dia(c.facturaEn),
    liberacionEn: dia(c.liberacionEn),
    metodoPago: c.metodoPago,
    proveedor: c.proveedor,
    notas: c.notas,
    perfiles: {
      total: c.perfiles.length,
      libres: cuenta('libre'),
      asignados: cuenta('asignado'),
      bloqueados: cuenta('bloqueado'),
      respaldos: cuenta('respaldo'),
    },
    creadoEn: c.creadoEn.toISOString(),
  };
}

function detalle(c: FilaDetalle): CuentaServicioDetalle {
  return {
    ...resumen(c),
    creadoPor: c.creadoPor,
    listaPerfiles: c.perfiles.map((p): PerfilCuentaPublico => ({
      id: p.id,
      numero: p.numero,
      nombre: p.nombre,
      estado: p.estado,
      tienePin: Boolean(p.pinCifrado),
      tieneMiembro: Boolean(p.usuarioMiembroCifrado),
      aptoWeb: p.aptoWeb,
      nota: p.nota,
      asignacion: p.suscripcion
        ? {
            suscripcionId: p.suscripcion.id,
            estado: p.suscripcion.estado,
            venceEn: iso(p.suscripcion.venceEn),
            cliente: p.suscripcion.cliente,
            plan: { id: p.suscripcion.plan.id, nombre: p.suscripcion.plan.nombre },
            terminada: TERMINADAS.includes(p.suscripcion.estado),
            precioMensualUsd: precioMensual(p.suscripcion.plan),
          }
        : null,
    })),
  };
}

/** «AAAA-MM-DD» de una columna DATE. */
export const dia = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export const fechaODb = (d: string | null | undefined) =>
  d === undefined ? undefined : d === null ? null : new Date(`${d}T00:00:00Z`);

const cuentaRepetida = () =>
  new ErrorApp(409, 'CUENTA_REPETIDA', 'Ya hay una cuenta guardada con ese correo o usuario.');

/**
 * Cuentas de servicio que NV revende y sus perfiles (lo que hacía el Gestor
 * con «correo, clave, perfiles y PIN»). Las credenciales se guardan cifradas y
 * nunca salen en listas, registros ni auditoría: se piden con «Ver
 * credenciales», que descifra en el momento, queda auditado y tiene límite.
 */
@Injectable()
export class CuentasService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(LimitesService) private readonly limites: LimitesService,
  ) {}

  /** Huella del correo o usuario: sirve para buscarlo sin descifrar. */
  huella(usuario: string) {
    return this.cifrador.huella(normalizarUsuario(usuario), CONTEXTO_HUELLA_USUARIO);
  }

  /** Datos para crear una cuenta con sus perfiles, ya cifrados. */
  datosNueva(
    id: string,
    e: Omit<CrearCuentaEntrada, 'servicioId'>,
    servicioId: string,
    actorId: string,
  ): Prisma.CuentaServicioUncheckedCreateInput {
    const perfiles = e.modo === 'completa' ? 1 : e.perfiles;
    return {
      id,
      servicioId,
      usuarioCifrado: this.cifrador.cifrar(e.usuario.trim(), contextoUsuario(id)),
      usuarioHuella: this.huella(e.usuario),
      pista: pistaUsuario(e.usuario),
      claveCifrada: this.cifrador.cifrar(e.clave, contextoClave(id)),
      modo: e.modo,
      ...(e.enEspera ? { estado: 'en_espera' as const } : {}),
      liberacionEn: fechaODb(e.liberacionEn) ?? null,
      plan: e.plan ?? null,
      pais: e.pais ?? null,
      costoUsd: e.costoUsd ?? '0',
      cicloMeses: e.cicloMeses ?? 1,
      facturaEn: fechaODb(e.facturaEn) ?? null,
      metodoPago: e.metodoPago ?? null,
      proveedor: e.proveedor ?? null,
      notas: e.notas ?? null,
      creadoPorId: actorId,
      perfiles: {
        create: Array.from({ length: perfiles }, (_, i) => {
          const datos = e.datosPerfiles?.[i];
          const perfilId = randomUUID();
          return {
            id: perfilId,
            numero: i + 1,
            nombre: datos?.nombre || nombrePerfil(e.modo, i + 1),
            pinCifrado: datos?.pin ? this.cifrador.cifrar(datos.pin, contextoPin(perfilId)) : null,
          };
        }),
      },
    };
  }

  async listar(f: ListarCuentasEntrada): Promise<PaginaCuentas> {
    const busqueda = f.busqueda?.trim();
    const where: Prisma.CuentaServicioWhereInput = {
      ...(f.servicioId ? { servicioId: f.servicioId } : {}),
      // Las borradas (retiradas) solo salen si se piden: viven en la Papelera.
      estado: f.estado ?? { not: 'retirada' },
      ...(f.conLibres ? { perfiles: { some: { estado: 'libre' } } } : {}),
      ...(busqueda
        ? {
            OR: [
              { usuarioHuella: this.huella(busqueda) },
              { pista: { contains: busqueda, mode: 'insensitive' } },
              { notas: { contains: busqueda, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [total, filas] = await Promise.all([
      this.prisma.cuentaServicio.count({ where }),
      this.prisma.cuentaServicio.findMany({
        where,
        include: INCLUIR_RESUMEN,
        orderBy: [{ estado: 'asc' }, { creadoEn: 'desc' }, { id: 'asc' }],
        skip: (f.pagina - 1) * f.porPagina,
        take: f.porPagina,
      }),
    ]);
    return { elementos: filas.map(resumen), total, pagina: f.pagina, porPagina: f.porPagina };
  }

  /**
   * Una plataforma con todas sus cuentas y quién usa cada perfil, como en el
   * Gestor. Con `cuentas.revelar` trae también el correo de cada cuenta (las
   * claves y los PIN nunca): queda una entrada en la auditoría.
   */
  async plataforma(
    auth: ContextoAuth,
    servicioId: string,
    cliente: InfoCliente,
  ): Promise<PlataformaCuentas> {
    const servicio = await this.prisma.servicio.findUnique({
      where: { id: servicioId },
      select: { id: true, nombre: true, slug: true, imagenId: true },
    });
    if (!servicio) throw Errores.noEncontrado('La plataforma');
    const filas = await this.prisma.cuentaServicio.findMany({
      where: { servicioId, estado: { not: 'retirada' } },
      include: INCLUIR_DETALLE,
      orderBy: [{ facturaEn: { sort: 'asc', nulls: 'last' } }, { creadoEn: 'asc' }],
    });
    const cuentas = filas.map(detalle);
    const ids = [
      ...new Set(
        cuentas.flatMap((c) =>
          c.listaPerfiles.flatMap((p) => (p.asignacion ? [p.asignacion.cliente.id] : [])),
        ),
      ),
    ];
    const datosClientes = ids.length
      ? await this.prisma.cliente.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            correo: true,
            responsable: true,
            contactos: {
              where: { tipo: { in: ['whatsapp', 'telegram'] } },
              select: { tipo: true, valor: true },
              orderBy: { creadoEn: 'desc' },
            },
          },
        })
      : [];
    const clientes: PlataformaCuentas['clientes'] = {};
    for (const c of datosClientes) {
      clientes[c.id] = {
        responsable: c.responsable,
        whatsapp: c.contactos.find((k) => k.tipo === 'whatsapp')?.valor ?? null,
        telegram: c.contactos.find((k) => k.tipo === 'telegram')?.valor ?? null,
        correo: c.correo,
      };
    }
    let correos: PlataformaCuentas['correos'] = null;
    let correosMiembros: PlataformaCuentas['correosMiembros'] = null;
    if (tienePermiso(auth.usuario.rol, 'cuentas.revelar') && filas.length > 0) {
      correos = {};
      correosMiembros = {};
      for (const f of filas) {
        correos[f.id] = this.cifrador.descifrar(f.usuarioCifrado, contextoUsuario(f.id));
        // Plan familiar: el correo propio de cada miembro, para buscarlo en Plataformas.
        for (const p of f.perfiles) {
          if (!p.usuarioMiembroCifrado) continue;
          correosMiembros[p.id] = this.cifrador.descifrar(
            p.usuarioMiembroCifrado,
            contextoMiembro(p.id),
          );
        }
      }
      await this.auditoria.registrar({
        actorId: auth.usuario.id,
        accion: 'cuenta.correos_vistos',
        entidad: 'servicio',
        entidadId: servicio.id,
        despues: { cuentas: filas.length },
        cliente,
      });
    }
    return {
      servicio: {
        id: servicio.id,
        nombre: servicio.nombre,
        slug: servicio.slug,
        logoUrl: servicio.imagenId ? urlMedio(servicio.imagenId) : null,
      },
      tipo: tipoPlataforma(servicio.nombre),
      cuentas,
      correos,
      correosMiembros,
      clientes,
      hoy: fechaCaracas(new Date()),
    };
  }

  async ver(id: string, tx: Tx | PrismaClient = this.prisma): Promise<CuentaServicioDetalle> {
    const c = await tx.cuentaServicio.findUnique({ where: { id }, include: INCLUIR_DETALLE });
    if (!c) throw Errores.noEncontrado('La cuenta');
    return detalle(c);
  }

  async crear(
    auth: ContextoAuth,
    e: CrearCuentaEntrada,
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    const servicio = await this.prisma.servicio.findUnique({
      where: { id: e.servicioId },
      select: { id: true },
    });
    if (!servicio) throw Errores.noEncontrado('El servicio');
    const id = randomUUID();
    const perfiles = e.modo === 'completa' ? 1 : e.perfiles;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.cuentaServicio.create({
          data: this.datosNueva(id, e, e.servicioId, auth.usuario.id),
        });
        await this.auditoria.registrar(
          {
            actorId: auth.usuario.id,
            accion: 'cuenta_servicio.creada',
            entidad: 'cuenta_servicio',
            entidadId: id,
            despues: {
              servicioId: e.servicioId,
              modo: e.modo,
              perfiles,
              conPin: e.datosPerfiles?.filter((p) => p?.pin).length ?? 0,
            },
            cliente,
          },
          tx,
        );
        return this.ver(id, tx);
      });
    } catch (err) {
      if (esUnicoDuplicado(err)) throw cuentaRepetida();
      throw err;
    }
  }

  async editar(
    auth: ContextoAuth,
    id: string,
    e: EditarCuentaEntrada,
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const c = await tx.cuentaServicio.findUnique({
          where: { id },
          select: {
            id: true,
            modo: true,
            estado: true,
            perfiles: { select: { id: true, numero: true, estado: true } },
          },
        });
        if (!c) throw Errores.noEncontrado('La cuenta');
        const cambios: string[] = [];
        const data: Prisma.CuentaServicioUpdateInput = {};
        if (e.usuario !== undefined) {
          data.usuarioCifrado = this.cifrador.cifrar(e.usuario.trim(), contextoUsuario(id));
          data.usuarioHuella = this.huella(e.usuario);
          data.pista = pistaUsuario(e.usuario);
          cambios.push('usuario');
        }
        if (e.clave !== undefined) {
          data.claveCifrada = this.cifrador.cifrar(e.clave, contextoClave(id));
          cambios.push('clave');
        }
        for (const campo of [
          'estado',
          'plan',
          'pais',
          'costoUsd',
          'cicloMeses',
          'metodoPago',
          'proveedor',
          'notas',
        ] as const) {
          if (e[campo] !== undefined) {
            (data as Record<string, unknown>)[campo] = e[campo];
            cambios.push(campo);
          }
        }
        // La fecha de la caída cuenta los días perdidos de sus clientes.
        if (e.estado && e.estado !== c.estado) {
          data.caidaEn = e.estado === 'caida' ? new Date() : null;
        }
        if (e.facturaEn !== undefined) {
          data.facturaEn = fechaODb(e.facturaEn);
          cambios.push('facturaEn');
        }
        if (e.liberacionEn !== undefined) {
          data.liberacionEn = fechaODb(e.liberacionEn);
          cambios.push('liberacionEn');
        }
        // Al anotarla en el inventario deja de esperar su liberación.
        if (c.estado === 'en_espera' && e.estado && e.estado !== 'en_espera') {
          data.liberacionEn = null;
        }
        if (e.perfiles !== undefined && e.perfiles !== c.perfiles.length) {
          if (c.modo === 'completa') {
            throw new ErrorApp(409, 'CUENTA_COMPLETA', 'Una cuenta completa tiene un solo cupo.');
          }
          await this.ajustarPerfiles(tx, c.id, c.perfiles, e.perfiles);
          cambios.push('perfiles');
        }
        await tx.cuentaServicio.update({ where: { id }, data });
        // Correo o clave nuevos: se avisa a quienes usan la cuenta (sin los datos).
        await encolarAvisoDatos(tx, id, null, [
          ...(cambios.includes('usuario') ? (['correo'] as const) : []),
          ...(cambios.includes('clave') ? (['clave'] as const) : []),
        ]);
        await this.auditoria.registrar(
          {
            actorId: auth.usuario.id,
            accion: 'cuenta_servicio.editada',
            entidad: 'cuenta_servicio',
            entidadId: id,
            // Solo qué cambió, nunca los valores de usuario o clave.
            despues: { cambios, ...(e.estado ? { estado: e.estado } : {}) },
            cliente,
          },
          tx,
        );
        return this.ver(id, tx);
      });
    } catch (err) {
      if (esUnicoDuplicado(err)) throw cuentaRepetida();
      throw err;
    }
  }

  /** Agrega perfiles al final o quita los últimos, solo si están libres. */
  private async ajustarPerfiles(
    tx: Tx,
    cuentaId: string,
    actuales: { id: string; numero: number; estado: string }[],
    total: number,
  ) {
    const ordenados = [...actuales].sort((a, b) => a.numero - b.numero);
    if (total > ordenados.length) {
      const ultimo = ordenados.at(-1)?.numero ?? 0;
      await tx.perfilCuenta.createMany({
        data: Array.from({ length: total - ordenados.length }, (_, i) => ({
          cuentaId,
          numero: ultimo + i + 1,
          nombre: nombrePerfil('perfiles', ultimo + i + 1),
        })),
      });
      return;
    }
    const sobran = ordenados.slice(total);
    if (sobran.some((p) => p.estado !== 'libre')) {
      throw new ErrorApp(
        409,
        'PERFILES_OCUPADOS',
        'Solo se pueden quitar perfiles libres. Libera los últimos perfiles antes de reducir la cuenta.',
      );
    }
    await tx.perfilCuenta.deleteMany({ where: { id: { in: sobran.map((p) => p.id) } } });
  }

  private async perfil(tx: Tx | PrismaClient, cuentaId: string, perfilId: string) {
    const p = await tx.perfilCuenta.findFirst({
      where: { id: perfilId, cuentaId },
      include: {
        cuenta: {
          select: { servicioId: true, estado: true, servicio: { select: { nombre: true } } },
        },
      },
    });
    if (!p) throw Errores.noEncontrado('El perfil');
    return p;
  }

  async editarPerfil(
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    e: EditarPerfilEntrada,
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    return this.prisma.$transaction(async (tx) => {
      const p = await this.perfil(tx, cuentaId, perfilId);
      const data: Prisma.PerfilCuentaUpdateInput = {};
      const cambios: string[] = [];
      if (e.nombre !== undefined) {
        data.nombre = e.nombre;
        cambios.push('nombre');
      }
      if (e.nota !== undefined) {
        data.nota = e.nota;
        cambios.push(e.nota === null ? 'nota_quitada' : 'nota');
      }
      if (e.pin !== undefined) {
        data.pinCifrado = e.pin === null ? null : this.cifrador.cifrar(e.pin, contextoPin(p.id));
        cambios.push(e.pin === null ? 'pin_quitado' : 'pin');
      }
      if (e.usuarioMiembro !== undefined) {
        data.usuarioMiembroCifrado =
          e.usuarioMiembro === null
            ? null
            : this.cifrador.cifrar(e.usuarioMiembro.trim(), contextoMiembro(p.id));
        cambios.push(e.usuarioMiembro === null ? 'miembro_quitado' : 'miembro');
      }
      if (e.claveMiembro !== undefined) {
        data.claveMiembroCifrada =
          e.claveMiembro === null
            ? null
            : this.cifrador.cifrar(e.claveMiembro, contextoClaveMiembro(p.id));
        cambios.push(e.claveMiembro === null ? 'clave_miembro_quitada' : 'clave_miembro');
      }
      if (e.respaldo !== undefined && e.respaldo !== (p.estado === 'respaldo')) {
        if (p.estado === 'asignado' || p.estado === 'bloqueado') {
          throw new ErrorApp(
            409,
            'PERFIL_NO_LIBRE',
            'Solo un perfil libre se guarda como respaldo.',
          );
        }
        data.estado = e.respaldo ? 'respaldo' : 'libre';
        cambios.push(e.respaldo ? 'respaldo' : 'respaldo_quitado');
      }
      if (e.bloqueado !== undefined && e.bloqueado !== (p.estado === 'bloqueado')) {
        if (p.estado === 'asignado') {
          throw new ErrorApp(409, 'PERFIL_ASIGNADO', 'Libera el perfil antes de bloquearlo.');
        }
        data.estado = e.bloqueado ? 'bloqueado' : 'libre';
        cambios.push(e.bloqueado ? 'bloqueado' : 'desbloqueado');
      }
      await tx.perfilCuenta.update({ where: { id: p.id }, data });
      if (p.estado === 'asignado') {
        const avisar: CambioAcceso[] = [];
        if (e.nombre !== undefined && e.nombre !== p.nombre) avisar.push('nombre');
        if (e.pin) avisar.push('pin');
        if (e.usuarioMiembro) avisar.push('correo_miembro');
        if (e.claveMiembro) avisar.push('clave_miembro');
        await encolarAvisoDatos(tx, cuentaId, p.id, avisar);
      }
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'perfil_cuenta.editado',
          entidad: 'perfil_cuenta',
          entidadId: p.id,
          despues: { cuentaId, numero: p.numero, cambios },
          cliente,
        },
        tx,
      );
      return this.ver(cuentaId, tx);
    });
  }

  /**
   * Pone los perfiles en el orden dado (el primero queda como 1). Cada perfil
   * se lleva su cliente, su PIN y su nota; «Perfil N» se renombra a su número.
   */
  async ordenarPerfiles(
    auth: ContextoAuth,
    cuentaId: string,
    perfilIds: string[],
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    return this.prisma.$transaction(async (tx) => {
      const actuales = await tx.perfilCuenta.findMany({
        where: { cuentaId },
        select: { id: true, numero: true, nombre: true },
      });
      if (!actuales.length) throw Errores.noEncontrado('La cuenta');
      const ids = new Set(actuales.map((p) => p.id));
      if (perfilIds.length !== actuales.length || perfilIds.some((id) => !ids.has(id))) {
        throw new ErrorApp(
          409,
          'ORDEN_DESACTUALIZADO',
          'Los perfiles cambiaron mientras ordenabas. Abre la cuenta otra vez.',
        );
      }
      const porId = new Map(actuales.map((p) => [p.id, p]));
      const antes = perfilIds.map((id) => porId.get(id)!.numero);
      // El número es único por cuenta y va de 1 a MAX_PERFILES_CUENTA: se mueve cada perfil
      // a su número cuando está libre y, para romper un ciclo, uno pasa antes a un número sin usar.
      const numero = new Map(actuales.map((p) => [p.id, p.numero]));
      const destino = new Map(perfilIds.map((id, i) => [id, i + 1]));
      const ocupados = () => new Set(numero.values());
      const mover = async (id: string, n: number) => {
        await tx.perfilCuenta.update({ where: { id }, data: { numero: n } });
        numero.set(id, n);
      };
      for (;;) {
        const pendientes = perfilIds.filter((id) => numero.get(id) !== destino.get(id));
        if (!pendientes.length) break;
        const usados = ocupados();
        const listo = pendientes.find((id) => !usados.has(destino.get(id)!));
        if (listo) {
          await mover(listo, destino.get(listo)!);
          continue;
        }
        const libre = Array.from({ length: MAX_PERFILES_CUENTA }, (_, i) => i + 1).find(
          (n) => !usados.has(n),
        );
        if (libre === undefined) {
          throw new ErrorApp(
            409,
            'SIN_NUMERO_LIBRE',
            `Con ${MAX_PERFILES_CUENTA} perfiles no se puede cambiar este orden. Quita un perfil libre y vuelve a intentarlo.`,
          );
        }
        await mover(pendientes[0]!, libre);
      }
      for (const [i, id] of perfilIds.entries()) {
        const p = porId.get(id)!;
        if (/^(Perfil )?\d+$/.test(p.nombre) && p.nombre !== `Perfil ${i + 1}`) {
          await tx.perfilCuenta.update({ where: { id }, data: { nombre: `Perfil ${i + 1}` } });
        }
      }
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cuenta_servicio.perfiles_ordenados',
          entidad: 'cuenta_servicio',
          entidadId: cuentaId,
          despues: { orden: antes },
          cliente,
        },
        tx,
      );
      return this.ver(cuentaId, tx);
    });
  }

  async asignar(
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    suscripcionId: string,
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    return this.prisma.$transaction(async (tx) => {
      await this.asignarEnTx(tx, auth, cuentaId, perfilId, suscripcionId, cliente);
      return this.ver(cuentaId, tx);
    });
  }

  /**
   * Perfil libre de una cuenta activa, bloqueado para esta transacción. Lo usa
   * el alta desde un perfil antes de crear nada.
   */
  async perfilLibre(tx: Tx, cuentaId: string, perfilId: string) {
    await tx.$queryRaw`SELECT id FROM perfiles_cuenta WHERE id = ${perfilId}::uuid FOR UPDATE`;
    const p = await this.perfil(tx, cuentaId, perfilId);
    if (p.cuenta.estado !== 'activa') {
      throw new ErrorApp(409, 'CUENTA_NO_ACTIVA', 'Solo se asignan perfiles de cuentas activas.');
    }
    if (p.estado !== 'libre' && p.estado !== 'respaldo') {
      throw new ErrorApp(
        409,
        'PERFIL_NO_LIBRE',
        p.estado === 'asignado' ? 'Este perfil ya está asignado.' : 'Este perfil está bloqueado.',
      );
    }
    return p;
  }

  /** Guarda (cifrados) el correo y la clave propios del miembro de un cupo. */
  async guardarMiembro(tx: Tx, perfilId: string, usuario: string, clave: string | null) {
    await tx.perfilCuenta.update({
      where: { id: perfilId },
      data: {
        usuarioMiembroCifrado: this.cifrador.cifrar(usuario.trim(), contextoMiembro(perfilId)),
        claveMiembroCifrada: clave
          ? this.cifrador.cifrar(clave, contextoClaveMiembro(perfilId))
          : null,
      },
    });
  }

  /** Asigna el perfil dentro de una transacción ya abierta. */
  async asignarEnTx(
    tx: Tx,
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    suscripcionId: string,
    cliente: InfoCliente,
  ): Promise<void> {
    const p = await this.perfil(tx, cuentaId, perfilId);
    if (p.cuenta.estado !== 'activa') {
      throw new ErrorApp(409, 'CUENTA_NO_ACTIVA', 'Solo se asignan perfiles de cuentas activas.');
    }
    if (p.estado !== 'libre' && p.estado !== 'respaldo') {
      throw new ErrorApp(
        409,
        'PERFIL_NO_LIBRE',
        p.estado === 'asignado' ? 'Este perfil ya está asignado.' : 'Este perfil está bloqueado.',
      );
    }
    const s = await tx.suscripcion.findUnique({
      where: { id: suscripcionId },
      select: {
        id: true,
        estado: true,
        plan: { select: { servicioId: true } },
        perfilCuenta: { select: { id: true } },
      },
    });
    if (!s) throw Errores.noEncontrado('La suscripción');
    if (s.plan.servicioId !== p.cuenta.servicioId) {
      throw new ErrorApp(409, 'OTRO_SERVICIO', 'La suscripción es de otro servicio.');
    }
    if (TERMINADAS.includes(s.estado)) {
      throw new ErrorApp(409, 'SUSCRIPCION_TERMINADA', 'La suscripción ya terminó.');
    }
    if (s.perfilCuenta) {
      throw new ErrorApp(409, 'SUSCRIPCION_CON_PERFIL', 'Esa suscripción ya tiene un perfil.');
    }
    // La condición sobre el estado evita que dos personas asignen el mismo perfil a la vez.
    const r = await tx.perfilCuenta.updateMany({
      where: { id: p.id, estado: { in: ['libre', 'respaldo'] } },
      data: { estado: 'asignado', suscripcionId: s.id, asignadoEn: new Date() },
    });
    if (r.count === 0) {
      throw new ErrorApp(409, 'PERFIL_NO_LIBRE', 'Este perfil ya está asignado.');
    }
    await this.auditoria.registrar(
      {
        actorId: auth.usuario.id,
        accion: 'perfil_cuenta.asignado',
        entidad: 'perfil_cuenta',
        entidadId: p.id,
        despues: { cuentaId, numero: p.numero, suscripcionId: s.id },
        cliente,
      },
      tx,
    );
  }

  /**
   * Cortar: libera el perfil. Con clave nueva se guarda en la cuenta (para que
   * el cliente cortado no siga entrando) y con PIN nuevo, en el perfil. Como en
   * el Gestor, el cupo de un miembro de plan familiar conserva su correo y la
   * clave nueva va al miembro (para borrarlo está «Eliminar»).
   */
  async liberar(
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    e: LiberarPerfilEntrada,
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.perfilCuenta.findFirst({
        where: { id: perfilId, cuentaId },
        select: {
          numero: true,
          cuenta: { select: { modo: true, servicio: { select: { nombre: true } } } },
          suscripcion: { select: { id: true, estado: true, venceEn: true } },
        },
      });
      const tipo = p ? tipoPlataforma(p.cuenta.servicio.nombre) : 'perfiles';
      const miembro =
        p !== null &&
        tipo === 'familiar' &&
        p.cuenta.modo !== 'completa' &&
        !esTitular(tipo, p.numero);
      // Cortar a alguien que aún está vigente pide el motivo: su suscripción queda
      // suspendida y el cliente ve «Suspendida: <motivo>».
      const sus = p?.suscripcion ?? null;
      const vigente =
        sus !== null &&
        (sus.estado === 'activa' || sus.estado === 'en_gracia') &&
        (!sus.venceEn || sus.venceEn >= inicioDiaCaracas(new Date(), 1));
      if (vigente && !e.motivo) {
        throw new ErrorApp(
          400,
          'MOTIVO_REQUERIDO',
          'Este cliente todavía no vence: escribe el motivo del corte.',
          { motivo: ['Escribe por qué lo cortas antes de tiempo.'] },
        );
      }
      await this.liberarEn(tx, auth, cuentaId, perfilId, e, cliente, miembro);
      // Igual que «Cortar» en Cortes: quien ya venció (o vence hoy) y se corta
      // queda suspendido, así sale de Vencimientos. Sin motivo visible: puede renovar.
      if (sus && !vigente && (sus.estado === 'activa' || sus.estado === 'en_gracia')) {
        await tx.suscripcion.update({ where: { id: sus.id }, data: { estado: 'suspendida' } });
        await tx.eventoSuscripcion.create({
          data: {
            suscripcionId: sus.id,
            tipo: 'suspension',
            actorId: auth.usuario.id,
            motivo: e.motivo ?? 'Cortado desde Plataformas: no renovó',
            datos: { de: sus.estado, a: 'suspendida', corte: true },
          },
        });
        await this.auditoria.registrar(
          {
            actorId: auth.usuario.id,
            accion: 'suscripcion.cortada',
            entidad: 'suscripcion',
            entidadId: sus.id,
            antes: { estado: sus.estado, perfilId },
            despues: { estado: 'suspendida' },
            cliente,
          },
          tx,
        );
      }
      if (sus && vigente && e.motivo) {
        await tx.suscripcion.update({
          where: { id: sus.id },
          data: { estado: 'suspendida', motivoSuspension: e.motivo },
        });
        await tx.eventoSuscripcion.create({
          data: {
            suscripcionId: sus.id,
            tipo: 'suspension',
            actorId: auth.usuario.id,
            motivo: e.motivo,
            datos: { de: sus.estado, a: 'suspendida', corte: true, anticipado: true },
          },
        });
        await this.auditoria.registrar(
          {
            actorId: auth.usuario.id,
            accion: 'suscripcion.cortada',
            entidad: 'suscripcion',
            entidadId: sus.id,
            antes: { estado: sus.estado, perfilId },
            despues: { estado: 'suspendida', motivo: e.motivo, anticipado: true },
            cliente,
          },
          tx,
        );
      }
      return this.ver(cuentaId, tx);
    });
  }

  /** Lo mismo que `liberar`, dentro de una transacción ya abierta (lo usa Cobros → Cortes). */
  async liberarEn(
    tx: Tx,
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    e: LiberarPerfilEntrada,
    cliente: InfoCliente,
    /**
     * Cupo de un miembro de plan familiar (como el corte del Gestor): conserva su
     * correo para volver a alquilarlo y la clave nueva va al miembro, no a la cuenta.
     */
    miembroFamiliar = false,
  ): Promise<void> {
    const p = await this.perfil(tx, cuentaId, perfilId);
    if (p.estado !== 'asignado') {
      throw new ErrorApp(409, 'PERFIL_NO_ASIGNADO', 'Este perfil no está asignado.');
    }
    // Un miembro sin correo propio entra con los datos de la cuenta: se trata como un perfil.
    const conserva = miembroFamiliar && Boolean(p.usuarioMiembroCifrado);
    await tx.perfilCuenta.update({
      where: { id: p.id },
      data: {
        estado: 'libre',
        suscripcionId: null,
        asignadoEn: null,
        ...(conserva
          ? e.nuevaClave
            ? {
                claveMiembroCifrada: this.cifrador.cifrar(e.nuevaClave, contextoClaveMiembro(p.id)),
              }
            : {}
          : { usuarioMiembroCifrado: null, claveMiembroCifrada: null }),
        ...(e.nuevoPin ? { pinCifrado: this.cifrador.cifrar(e.nuevoPin, contextoPin(p.id)) } : {}),
      },
    });
    if (e.nuevaClave && !conserva) {
      await tx.cuentaServicio.update({
        where: { id: cuentaId },
        data: { claveCifrada: this.cifrador.cifrar(e.nuevaClave, contextoClave(cuentaId)) },
      });
      // Los demás clientes de la cuenta reciben el aviso de la clave nueva.
      await encolarAvisoDatos(tx, cuentaId, null, ['clave']);
    }
    await this.auditoria.registrar(
      {
        actorId: auth.usuario.id,
        accion: 'perfil_cuenta.liberado',
        entidad: 'perfil_cuenta',
        entidadId: p.id,
        // Solo qué cambió, nunca la clave ni el PIN.
        despues: {
          cuentaId,
          numero: p.numero,
          suscripcionId: p.suscripcionId,
          claveNueva: Boolean(e.nuevaClave),
          pinNuevo: Boolean(e.nuevoPin),
          ...(conserva ? { miembroConservado: true } : {}),
        },
        cliente,
      },
      tx,
    );
  }

  /** Entrega web: qué se entregaría ahora, los siguientes y lo que falta revisar. */
  /**
   * Entrega web. Con permiso de ver datos, también el correo completo de cada
   * cuenta con lugares libres (queda en la auditoría), para saber qué hay disponible.
   */
  async entregaWeb(
    auth?: ContextoAuth,
    cliente?: InfoCliente,
    ahora = new Date(),
  ): Promise<EntregaWebServicio[]> {
    const lista = await entregaWeb(this.prisma, ahora);
    if (!auth || !tienePermiso(auth.usuario.rol, 'cuentas.revelar')) return lista;
    const ids = [
      ...new Set(lista.flatMap((s) => [...s.todosAptos, ...s.porRevisar].map((l) => l.cuentaId))),
    ];
    if (ids.length === 0) return lista;
    const cuentas = await this.prisma.cuentaServicio.findMany({
      where: { id: { in: ids } },
      select: { id: true, usuarioCifrado: true },
    });
    const correos = new Map(
      cuentas.map((c) => [c.id, this.cifrador.descifrar(c.usuarioCifrado, contextoUsuario(c.id))]),
    );
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'cuenta.correos_vistos',
      entidad: 'servicio',
      entidadId: null,
      despues: { cuentas: ids.length, para: 'entrega_web' },
      ...(cliente ? { cliente } : {}),
    });
    return lista.map((s) => ({
      ...s,
      correos: Object.fromEntries(
        [...s.todosAptos, ...s.porRevisar].flatMap((l) => {
          const c = correos.get(l.cuentaId);
          return c ? [[l.cuentaId, c]] : [];
        }),
      ),
    }));
  }

  /**
   * Revisión manual de la entrega web: solo un lugar libre se marca como apto
   * (se desmarca en cualquier estado). No toca `actualizado_en`, que ordena la
   * entrega por el tiempo que el lugar lleva libre.
   */
  async marcarAptos(
    auth: ContextoAuth,
    e: MarcarAptosEntrada,
    cliente: InfoCliente,
  ): Promise<{ marcados: number; omitidos: number }> {
    const ids = [...new Set(e.perfilIds)];
    return this.prisma.$transaction(async (tx) => {
      const marcados = e.apto
        ? await tx.$executeRaw`UPDATE perfiles_cuenta
            SET apto_web = true, apto_revisado_en = now(), apto_revisado_por_id = ${auth.usuario.id}::uuid
            WHERE id = ANY(${ids}::uuid[]) AND estado = 'libre' AND NOT apto_web`
        : await tx.$executeRaw`UPDATE perfiles_cuenta
            SET apto_web = false, apto_revisado_en = now(), apto_revisado_por_id = ${auth.usuario.id}::uuid
            WHERE id = ANY(${ids}::uuid[]) AND apto_web`;
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: e.apto ? 'perfil_cuenta.apto_web' : 'perfil_cuenta.no_apto_web',
          entidad: 'perfil_cuenta',
          entidadId: ids.length === 1 ? ids[0]! : null,
          despues: { perfilIds: ids.slice(0, 300), cambiados: marcados },
          cliente,
        },
        tx,
      );
      return { marcados, omitidos: ids.length - marcados };
    });
  }

  /**
   * Lugares libres del mismo servicio donde se puede mover al cliente de un
   * perfil. Con permiso de ver datos, también el correo completo de cada cuenta
   * (queda en la auditoría) para saber en qué cuenta está cada lugar.
   */
  async destinos(
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    cliente: InfoCliente,
  ): Promise<DestinoMover[]> {
    const p = await this.perfil(this.prisma, cuentaId, perfilId);
    const cuentas = await this.prisma.cuentaServicio.findMany({
      where: {
        servicioId: p.cuenta.servicioId,
        estado: 'activa',
        // Solo cuentas vigentes: con fecha y que no haya pasado (día de Venezuela).
        facturaEn: { gte: new Date(`${fechaCaracas(new Date())}T00:00:00.000Z`) },
        perfiles: { some: { estado: { in: ['libre', 'respaldo'] }, id: { not: p.id } } },
      },
      select: {
        id: true,
        pista: true,
        plan: true,
        facturaEn: true,
        modo: true,
        usuarioCifrado: true,
        _count: { select: { perfiles: true } },
        perfiles: {
          orderBy: { numero: 'asc' },
          select: { id: true, numero: true, nombre: true, estado: true },
        },
      },
      // La que vence más tarde primero: así el cliente no se queda sin servicio.
      orderBy: [{ facturaEn: { sort: 'desc', nulls: 'last' } }, { creadoEn: 'asc' }],
      take: 80,
    });
    const verCorreos = tienePermiso(auth.usuario.rol, 'cuentas.revelar') && cuentas.length > 0;
    if (verCorreos) {
      await this.auditoria.registrar({
        actorId: auth.usuario.id,
        accion: 'cuenta.correos_vistos',
        entidad: 'perfil_cuenta',
        entidadId: p.id,
        despues: { cuentas: cuentas.length, para: 'mover' },
        cliente,
      });
    }
    return cuentas.map((c) => ({
      cuentaId: c.id,
      pista: c.pista,
      correo: verCorreos ? this.cifrador.descifrar(c.usuarioCifrado, contextoUsuario(c.id)) : null,
      plan: c.plan,
      facturaEn: dia(c.facturaEn),
      modo: c.modo,
      individual: esCuentaIndividual(c.modo, c._count.perfiles),
      total: c._count.perfiles,
      ocupados: c.perfiles.filter((x) => x.estado === 'asignado').length,
      perfiles: c.perfiles
        .filter((x) => (x.estado === 'libre' || x.estado === 'respaldo') && x.id !== p.id)
        .map((x) => ({
          id: x.id,
          numero: x.numero,
          nombre: x.nombre,
          respaldo: x.estado === 'respaldo',
        })),
    }));
  }

  /**
   * Mover: el cliente pasa a otro perfil libre (de esta u otra cuenta del mismo
   * servicio) con su suscripción y fechas; el lugar viejo queda libre. Cada
   * perfil conserva su PIN.
   */
  async mover(
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    e: MoverPerfilEntrada,
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    const destinoPerfilId = e.destinoPerfilId;
    return this.prisma.$transaction(async (tx) => {
      const viejo = await this.perfil(tx, cuentaId, perfilId);
      if (viejo.estado !== 'asignado' || !viejo.suscripcionId) {
        throw new ErrorApp(409, 'PERFIL_NO_ASIGNADO', 'Este perfil no tiene un cliente.');
      }
      if (destinoPerfilId === viejo.id) {
        throw new ErrorApp(409, 'MISMO_PERFIL', 'Elige otro perfil.');
      }
      const destino = await tx.perfilCuenta.findUnique({
        where: { id: destinoPerfilId },
        include: { cuenta: { select: { id: true, servicioId: true, estado: true } } },
      });
      if (!destino) throw Errores.noEncontrado('El perfil de destino');
      if (destino.cuenta.servicioId !== viejo.cuenta.servicioId) {
        throw new ErrorApp(409, 'OTRO_SERVICIO', 'El destino es de otro servicio.');
      }
      if (destino.cuenta.estado !== 'activa') {
        throw new ErrorApp(409, 'CUENTA_NO_ACTIVA', 'La cuenta de destino no está activa.');
      }
      const suscripcionId = viejo.suscripcionId;
      // Primero se suelta el viejo (la suscripción solo puede tener un perfil).
      await tx.perfilCuenta.update({
        where: { id: viejo.id },
        data: {
          estado: 'libre',
          suscripcionId: null,
          asignadoEn: null,
          usuarioMiembroCifrado: null,
          claveMiembroCifrada: null,
        },
      });
      const r = await tx.perfilCuenta.updateMany({
        where: { id: destino.id, estado: { in: ['libre', 'respaldo'] } },
        data: { estado: 'asignado', suscripcionId, asignadoEn: new Date() },
      });
      if (r.count === 0) {
        throw new ErrorApp(409, 'PERFIL_NO_LIBRE', 'Ese perfil ya no está libre. Elige otro.');
      }
      // El correo propio del miembro (plan familiar) viaja con él, salvo que pase a
      // alquiler (solo el cliente) o que se escriba otro correo para el cupo nuevo.
      const tipo = tipoPlataforma(viejo.cuenta.servicio.nombre);
      const aCupo = tipo === 'familiar' && !esTitular(tipo, destino.numero);
      const nuevoMiembro = aCupo && e.usuarioMiembro ? e.usuarioMiembro : null;
      const viaja =
        !e.soloCliente &&
        !nuevoMiembro &&
        (viejo.usuarioMiembroCifrado || viejo.claveMiembroCifrada);
      if (nuevoMiembro) {
        await tx.perfilCuenta.update({
          where: { id: destino.id },
          data: {
            usuarioMiembroCifrado: this.cifrador.cifrar(nuevoMiembro, contextoMiembro(destino.id)),
            claveMiembroCifrada: e.claveMiembro
              ? this.cifrador.cifrar(e.claveMiembro, contextoClaveMiembro(destino.id))
              : null,
          },
        });
      } else if (viaja) {
        const miembro = viejo.usuarioMiembroCifrado
          ? this.cifrador.descifrar(viejo.usuarioMiembroCifrado, contextoMiembro(viejo.id))
          : null;
        const claveMiembro = viejo.claveMiembroCifrada
          ? this.cifrador.descifrar(viejo.claveMiembroCifrada, contextoClaveMiembro(viejo.id))
          : null;
        await tx.perfilCuenta.update({
          where: { id: destino.id },
          data: {
            usuarioMiembroCifrado: miembro
              ? this.cifrador.cifrar(miembro, contextoMiembro(destino.id))
              : null,
            claveMiembroCifrada: claveMiembro
              ? this.cifrador.cifrar(claveMiembro, contextoClaveMiembro(destino.id))
              : null,
          },
        });
      }
      // En otro lugar cambian sus datos de acceso: se le avisa.
      await encolarAvisoDatos(tx, destino.cuenta.id, destino.id, [
        'movido',
        'correo',
        'clave',
        'pin',
      ]);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'perfil_cuenta.movido',
          entidad: 'perfil_cuenta',
          entidadId: destino.id,
          antes: { cuentaId, numero: viejo.numero },
          // Sin correos ni claves: solo cómo se movió.
          despues: {
            cuentaId: destino.cuenta.id,
            numero: destino.numero,
            suscripcionId,
            ...(e.soloCliente ? { soloCliente: true } : {}),
            ...(nuevoMiembro ? { correoMiembroNuevo: true } : {}),
          },
          cliente,
        },
        tx,
      );
      return this.ver(destino.cuenta.id, tx);
    });
  }

  /** Una cuenta completa pasa a venderse por perfiles; lo asignado queda en el perfil 1. */
  async pasarAIndividuales(
    auth: ContextoAuth,
    id: string,
    perfiles: number,
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    return this.prisma.$transaction(async (tx) => {
      const [fila] = await tx.$queryRaw<{ modo: string }[]>`
        SELECT modo FROM cuentas_servicio WHERE id = ${id}::uuid FOR UPDATE`;
      if (!fila) throw Errores.noEncontrado('La cuenta');
      if (fila.modo !== 'completa') {
        throw new ErrorApp(409, 'YA_INDIVIDUAL', 'Esta cuenta ya se vende por perfiles.');
      }
      const actuales = await tx.perfilCuenta.findMany({
        where: { cuentaId: id },
        select: { id: true, numero: true, estado: true },
      });
      await tx.cuentaServicio.update({ where: { id }, data: { modo: 'perfiles' } });
      await tx.perfilCuenta.updateMany({
        where: { cuentaId: id, numero: 1 },
        data: { nombre: nombrePerfil('perfiles', 1) },
      });
      await this.ajustarPerfiles(tx, id, actuales, perfiles);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'cuenta_servicio.individuales',
          entidad: 'cuenta_servicio',
          entidadId: id,
          antes: { modo: 'completa' },
          despues: { modo: 'perfiles', perfiles },
          cliente,
        },
        tx,
      );
      return this.ver(id, tx);
    });
  }

  /** Cola de reposición: perfiles con clientes vigentes en cuentas caídas, la caída más vieja primero. */
  async porReponer(ahora = new Date()): Promise<PerfilPorReponer[]> {
    const perfiles = await this.prisma.perfilCuenta.findMany({
      where: {
        estado: 'asignado',
        cuenta: { estado: 'caida' },
        suscripcion: { estado: { notIn: [...TERMINADAS] } },
      },
      include: {
        cuenta: {
          select: {
            id: true,
            pista: true,
            caidaEn: true,
            servicio: { select: { id: true, nombre: true } },
          },
        },
        suscripcion: {
          select: {
            id: true,
            estado: true,
            venceEn: true,
            cliente: { select: { id: true, nombre: true } },
          },
        },
      },
      orderBy: [{ cuenta: { caidaEn: 'asc' } }, { cuentaId: 'asc' }, { numero: 'asc' }],
      take: 500,
    });
    const servicios = [...new Set(perfiles.map((p) => p.cuenta.servicio.id))];
    const libres = servicios.length
      ? await this.prisma.perfilCuenta.groupBy({
          by: ['cuentaId'],
          where: {
            estado: { in: ['libre', 'respaldo'] },
            cuenta: { estado: 'activa', servicioId: { in: servicios } },
          },
          _count: true,
        })
      : [];
    const cuentasLibres = libres.length
      ? await this.prisma.cuentaServicio.findMany({
          where: { id: { in: libres.map((l) => l.cuentaId) } },
          select: { id: true, servicioId: true },
        })
      : [];
    const libresPorServicio = new Map<string, number>();
    for (const l of libres) {
      const sid = cuentasLibres.find((c) => c.id === l.cuentaId)?.servicioId;
      if (sid) libresPorServicio.set(sid, (libresPorServicio.get(sid) ?? 0) + l._count);
    }
    return perfiles.flatMap((p) =>
      p.suscripcion
        ? [
            {
              perfilId: p.id,
              cuentaId: p.cuenta.id,
              cuentaPista: p.cuenta.pista,
              perfil: { numero: p.numero, nombre: p.nombre },
              servicio: p.cuenta.servicio,
              suscripcion: {
                id: p.suscripcion.id,
                cliente: p.suscripcion.cliente,
                estado: p.suscripcion.estado,
                venceEn: iso(p.suscripcion.venceEn),
              },
              caidaEn: iso(p.cuenta.caidaEn),
              diasPerdidos: diasPerdidos(p.cuenta.caidaEn, ahora),
              libres: libresPorServicio.get(p.cuenta.servicio.id) ?? 0,
            },
          ]
        : [],
    );
  }

  /**
   * Pasa el cliente de un perfil de una cuenta caída a un perfil libre de otra
   * cuenta activa del mismo servicio y, si se pide, le suma los días perdidos.
   */
  async reponer(
    auth: ContextoAuth,
    perfilId: string,
    e: ReponerPerfilEntrada,
    cliente: InfoCliente,
  ): Promise<ResultadoReposicion> {
    return this.prisma.$transaction(async (tx) => {
      const viejo = await tx.perfilCuenta.findUnique({
        where: { id: perfilId },
        include: {
          cuenta: { select: { id: true, servicioId: true, estado: true, caidaEn: true } },
        },
      });
      if (!viejo) throw Errores.noEncontrado('El perfil');
      if (viejo.cuenta.estado !== 'caida' || viejo.estado !== 'asignado' || !viejo.suscripcionId) {
        throw new ErrorApp(
          409,
          'NADA_QUE_REPONER',
          'Este perfil no tiene un cliente en una cuenta caída.',
        );
      }
      // Primero un perfil de respaldo; si no hay, uno libre de la cuenta que conviene llenar.
      const incluir = { cuenta: { select: { id: true, pista: true } } } as const;
      const enCuenta = {
        estado: 'activa',
        servicioId: viejo.cuenta.servicioId,
        ...(e.cuentaId ? { id: e.cuentaId } : {}),
      } as const;
      const destino =
        (await tx.perfilCuenta.findFirst({
          where: { estado: 'respaldo', cuenta: enCuenta },
          orderBy: [{ cuenta: { creadoEn: 'asc' } }, { numero: 'asc' }],
          include: incluir,
        })) ??
        (await tx.perfilCuenta.findFirst({
          where: {
            estado: 'libre',
            cuenta: enCuenta,
            ...(e.cuentaId
              ? {}
              : {
                  cuentaId: (await this.cuentaParaLlenar(tx, viejo.cuenta.servicioId)) ?? undefined,
                }),
          },
          orderBy: { numero: 'asc' },
          include: incluir,
        }));
      if (!destino) {
        throw new ErrorApp(
          409,
          'SIN_PERFILES_LIBRES',
          e.cuentaId
            ? 'Esa cuenta no tiene perfiles libres.'
            : 'No hay perfiles libres de este servicio. Agrega una cuenta al inventario.',
        );
      }
      const suscripcionId = viejo.suscripcionId;
      // Primero se suelta el viejo (la suscripción solo puede tener un perfil).
      await tx.perfilCuenta.update({
        where: { id: viejo.id },
        data: { estado: 'libre', suscripcionId: null, asignadoEn: null },
      });
      const r = await tx.perfilCuenta.updateMany({
        where: { id: destino.id, estado: destino.estado },
        data: { estado: 'asignado', suscripcionId, asignadoEn: new Date() },
      });
      if (r.count === 0) {
        throw new ErrorApp(
          409,
          'PERFIL_NO_LIBRE',
          'Ese perfil se acaba de ocupar. Intenta de nuevo.',
        );
      }
      let dias = 0;
      if (e.compensar) {
        dias = diasPerdidos(viejo.cuenta.caidaEn, new Date());
        if (dias > 0) {
          await tx.$executeRaw`UPDATE suscripciones SET vence_en = vence_en + make_interval(days => ${dias}::int), actualizado_en = now()
            WHERE id = ${suscripcionId}::uuid AND vence_en IS NOT NULL`;
        }
      }
      await encolarAvisoDatos(tx, destino.cuenta.id, destino.id, [
        'movido',
        'correo',
        'clave',
        'pin',
      ]);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'perfil_cuenta.repuesto',
          entidad: 'perfil_cuenta',
          entidadId: destino.id,
          antes: { cuentaId: viejo.cuenta.id, numero: viejo.numero },
          despues: {
            cuentaId: destino.cuenta.id,
            numero: destino.numero,
            suscripcionId,
            diasCompensados: dias,
          },
          cliente,
        },
        tx,
      );
      return {
        cuentaId: destino.cuenta.id,
        cuentaPista: destino.cuenta.pista,
        perfil: { numero: destino.numero, nombre: destino.nombre },
        diasCompensados: dias,
      };
    });
  }

  /** La cuenta activa del servicio con menos perfiles libres (pero alguno): así se llenan una a una. */
  private async cuentaParaLlenar(tx: Tx, servicioId: string): Promise<string | null> {
    const [fila] = await tx.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM cuentas_servicio c JOIN perfiles_cuenta p ON p.cuenta_id = c.id AND p.estado = 'libre'
      WHERE c.servicio_id = ${servicioId}::uuid AND c.estado = 'activa'
      GROUP BY c.id ORDER BY count(*) ASC, c.creado_en ASC LIMIT 1`;
    return fila?.id ?? null;
  }

  /** Suscripciones vigentes del mismo servicio que todavía no tienen perfil. */
  async asignables(cuentaId: string, busqueda?: string): Promise<SuscripcionAsignable[]> {
    const c = await this.prisma.cuentaServicio.findUnique({
      where: { id: cuentaId },
      select: { servicioId: true },
    });
    if (!c) throw Errores.noEncontrado('La cuenta');
    const filas = await this.prisma.suscripcion.findMany({
      where: {
        plan: { servicioId: c.servicioId },
        estado: { notIn: [...TERMINADAS] },
        perfilCuenta: null,
        ...(busqueda?.trim()
          ? { cliente: { nombre: { contains: busqueda.trim(), mode: 'insensitive' } } }
          : {}),
      },
      select: {
        id: true,
        estado: true,
        venceEn: true,
        cliente: { select: { id: true, nombre: true } },
        plan: { select: { id: true, nombre: true } },
      },
      orderBy: [{ creadoEn: 'desc' }, { id: 'asc' }],
      take: 50,
    });
    return filas.map((s) => ({ ...s, venceEn: iso(s.venceEn) }));
  }

  /** Descifra usuario, clave y PIN. Con límite por persona y siempre auditado. */
  async revelar(auth: ContextoAuth, id: string, cliente: InfoCliente): Promise<CredencialesCuenta> {
    if (!sinLimiteRevelar(auth)) {
      await this.limites.consumir(`revelar_cuenta:${auth.usuario.id}`, LIMITE_REVELAR_CUENTA);
    }
    const c = await this.prisma.cuentaServicio.findUnique({
      where: { id },
      select: {
        id: true,
        usuarioCifrado: true,
        claveCifrada: true,
        perfiles: {
          orderBy: { numero: 'asc' },
          select: {
            id: true,
            numero: true,
            nombre: true,
            pinCifrado: true,
            usuarioMiembroCifrado: true,
            claveMiembroCifrada: true,
          },
        },
      },
    });
    if (!c) throw Errores.noEncontrado('La cuenta');
    const credenciales: CredencialesCuenta = {
      usuario: this.cifrador.descifrar(c.usuarioCifrado, contextoUsuario(c.id)),
      clave: this.cifrador.descifrar(c.claveCifrada, contextoClave(c.id)),
      perfiles: c.perfiles.map((p) => ({
        numero: p.numero,
        nombre: p.nombre,
        pin: p.pinCifrado ? this.cifrador.descifrar(p.pinCifrado, contextoPin(p.id)) : null,
        usuarioMiembro: p.usuarioMiembroCifrado
          ? this.cifrador.descifrar(p.usuarioMiembroCifrado, contextoMiembro(p.id))
          : null,
        claveMiembro: p.claveMiembroCifrada
          ? this.cifrador.descifrar(p.claveMiembroCifrada, contextoClaveMiembro(p.id))
          : null,
      })),
    };
    await this.auditoria.registrar({
      actorId: auth.usuario.id,
      accion: 'cuenta_servicio.credenciales_vistas',
      entidad: 'cuenta_servicio',
      entidadId: c.id,
      despues: { perfilesConPin: credenciales.perfiles.filter((p) => p.pin).length },
      cliente,
    });
    return credenciales;
  }
}
