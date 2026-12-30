import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@nv/db';
import {
  type CuentaServicioDetalle,
  type EntregaWebServicio,
  type LiberarPerfilEntrada,
  type MarcarAptosEntrada,
  type SuscripcionAsignable,
  esTitular,
  tienePermiso,
  tipoPlataforma,
} from '@nv/shared';
import { inicioDiaCaracas } from '../automatizaciones/horario.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { encolarAvisoDatos } from './aviso-datos.js';
import { entregaWeb } from './stock-cuentas.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { iso } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import {
  type Tx,
  TERMINADAS,
  contextoUsuario,
  contextoClave,
  contextoPin,
  contextoMiembro,
  contextoClaveMiembro,
  perfilDeCuenta,
} from './cuentas-comun.js';
import { CuentasService } from './cuentas.service.js';

/**
 * Qué suscripción usa cada perfil: asignar, liberar, elegir los que entrega la
 * web y buscar a quién se le puede dar uno. Los métodos con `tx` se usan dentro
 * de la transacción de quien llama (altas, cortes y entregas).
 */
@Injectable()
export class AsignacionPerfilesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
    @Inject(CuentasService) private readonly cuentas: CuentasService,
  ) {}

  async asignar(
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    suscripcionId: string,
    cliente: InfoCliente,
  ): Promise<CuentaServicioDetalle> {
    return this.prisma.$transaction(async (tx) => {
      await this.asignarEnTx(tx, auth, cuentaId, perfilId, suscripcionId, cliente);
      return this.cuentas.ver(cuentaId, tx);
    });
  }

  /**
   * Perfil libre de una cuenta activa, bloqueado para esta transacción. Lo usa
   * el alta desde un perfil antes de crear nada.
   */
  async perfilLibre(tx: Tx, cuentaId: string, perfilId: string) {
    await tx.$queryRaw`SELECT id FROM perfiles_cuenta WHERE id = ${perfilId}::uuid FOR UPDATE`;
    const p = await perfilDeCuenta(tx, cuentaId, perfilId);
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
    const p = await perfilDeCuenta(tx, cuentaId, perfilId);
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
      return this.cuentas.ver(cuentaId, tx);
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
    const p = await perfilDeCuenta(tx, cuentaId, perfilId);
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
}
