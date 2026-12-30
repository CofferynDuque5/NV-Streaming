import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@nv/db';
import {
  type CuentaServicioDetalle,
  type DestinoMover,
  type MoverPerfilEntrada,
  type PerfilPorReponer,
  type ReponerPerfilEntrada,
  type ResultadoReposicion,
  esCuentaIndividual,
  esTitular,
  tienePermiso,
  tipoPlataforma,
} from '@nv/shared';
import { fechaCaracas } from '../automatizaciones/horario.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { encolarAvisoDatos } from './aviso-datos.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import {
  type Tx,
  TERMINADAS,
  contextoUsuario,
  contextoMiembro,
  contextoClaveMiembro,
  dia,
  perfilDeCuenta,
} from './cuentas-comun.js';
import { CuentasService } from './cuentas.service.js';

/** Días completos desde la caída (0 si no hay fecha). */
function diasPerdidos(caidaEn: Date | null, ahora: Date): number {
  return caidaEn ? Math.max(0, Math.floor((ahora.getTime() - caidaEn.getTime()) / 86_400_000)) : 0;
}

/**
 * Pasar a un cliente de una cuenta a otra: mover su perfil a mano o reponer los
 * que quedaron en una cuenta caída, con el aviso de sus datos nuevos.
 */
@Injectable()
export class ReposicionPerfilesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(CuentasService) private readonly cuentas: CuentasService,
  ) {}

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
    const p = await perfilDeCuenta(this.prisma, cuentaId, perfilId);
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
      const viejo = await perfilDeCuenta(tx, cuentaId, perfilId);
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
      return this.cuentas.ver(destino.cuenta.id, tx);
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
}
