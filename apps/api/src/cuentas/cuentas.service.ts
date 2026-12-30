import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@nv/db';
import {
  type CredencialesCuenta,
  type CrearCuentaEntrada,
  type CuentaServicioDetalle,
  type CuentaServicioResumen,
  type EditarCuentaEntrada,
  type EditarPerfilEntrada,
  type ListarCuentasEntrada,
  type PaginaCuentas,
  type PerfilCuentaPublico,
  type PlataformaCuentas,
  MAX_PERFILES_CUENTA,
  tienePermiso,
  tipoPlataforma,
  urlMedio,
} from '@nv/shared';
import { fechaCaracas } from '../automatizaciones/horario.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { type CambioAcceso, encolarAvisoDatos } from './aviso-datos.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { dec2, esUnicoDuplicado, iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { LimitesService } from '../limites/limites.service.js';
import {
  type Tx,
  LIMITE_REVELAR_CUENTA,
  sinLimiteRevelar,
  TERMINADAS,
  CONTEXTO_HUELLA_USUARIO,
  contextoUsuario,
  contextoClave,
  contextoPin,
  contextoMiembro,
  contextoClaveMiembro,
  normalizarUsuario,
  pistaUsuario,
  dia,
  fechaODb,
  perfilDeCuenta,
} from './cuentas-comun.js';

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

  async editarPerfil(
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    e: EditarPerfilEntrada,
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    return this.prisma.$transaction(async (tx) => {
      const p = await perfilDeCuenta(tx, cuentaId, perfilId);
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
