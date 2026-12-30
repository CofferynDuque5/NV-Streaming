import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@nv/db';
import {
  type AltaPerfilEntrada,
  esCuentaIndividual,
  esTitular,
  type Permiso,
  type ResultadoAltaPerfil,
  tienePermiso,
  tipoPlataforma,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { ClientesService } from '../clientes/clientes.service.js';
import { FacturacionService } from '../cobros/facturacion.service.js';
import { PagosService } from '../cobros/pagos.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { ErrorApp } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import { D, sumarDuracion } from '../dinero/dinero.js';
import { SuscripcionesService } from '../suscripciones/suscripciones.service.js';
import { CuentasService } from './cuentas.service.js';
import { AsignacionPerfilesService } from './asignacion-perfiles.service.js';

/**
 * Alta desde un perfil libre, como en el Gestor: en una sola transacción crea
 * el cliente (si es nuevo), la suscripción activa con su vencimiento, la venta
 * pagada (si se indicó cómo pagó, para Caja y Balance) y asigna el perfil.
 */
@Injectable()
export class AltaPerfilService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(CuentasService) private readonly cuentas: CuentasService,
    @Inject(AsignacionPerfilesService) private readonly asignacion: AsignacionPerfilesService,
    @Inject(ClientesService) private readonly clientes: ClientesService,
    @Inject(SuscripcionesService) private readonly suscripciones: SuscripcionesService,
    @Inject(FacturacionService) private readonly facturacion: FacturacionService,
    @Inject(PagosService) private readonly pagos: PagosService,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
  ) {}

  async alta(
    auth: ContextoAuth,
    cuentaId: string,
    perfilId: string,
    e: AltaPerfilEntrada,
    cliente: InfoCliente,
  ): Promise<ResultadoAltaPerfil> {
    const necesita: Permiso[] = [
      'suscripciones.crear',
      ...(e.clienteNuevo ? (['clientes.gestionar'] as const) : []),
      ...(e.metodoCobroId ? (['pagos.gestionar'] as const) : []),
    ];
    const falta = necesita.find((x) => !tienePermiso(auth.usuario.rol, x));
    if (falta) {
      throw new ErrorApp(403, 'SIN_PERMISO', 'Tu rol no permite hacer esta alta completa.');
    }
    const r = await this.prisma.$transaction(async (tx) => {
      const p = await this.asignacion.perfilLibre(tx, cuentaId, perfilId);
      const cuenta = await tx.cuentaServicio.findUniqueOrThrow({
        where: { id: cuentaId },
        select: { servicioId: true, servicio: { select: { nombre: true } } },
      });
      const tipo = tipoPlataforma(cuenta.servicio.nombre);
      const conMiembro = tipo === 'familiar' && !esTitular(tipo, p.numero);
      if (!conMiembro && (e.usuarioMiembro || e.claveMiembro)) {
        throw new ErrorApp(
          400,
          'DATOS_INVALIDOS',
          'El correo propio solo va en los cupos de un plan familiar.',
          { usuarioMiembro: ['Este lugar entra con los datos de la cuenta.'] },
        );
      }

      const plan = await this.suscripciones.planContratable(tx, auth, e.planId);
      if (plan.servicioId !== cuenta.servicioId) {
        throw new ErrorApp(409, 'OTRO_SERVICIO', 'Ese plan es de otro servicio.');
      }
      if (plan.tipo !== 'suscripcion') {
        throw new ErrorApp(409, 'PLAN_NO_DISPONIBLE', 'Elige un plan de suscripción.');
      }

      const titular = e.clienteNuevo
        ? await this.clientes.crearEnTx(
            tx,
            auth,
            { ...e.clienteNuevo, aceptaWhatsapp: e.clienteNuevo.aceptaWhatsapp ?? false },
            cliente,
          )
        : await this.clientes.exigirAlcance(auth, e.clienteId ?? '', tx);
      if (titular.estado !== 'activo') {
        throw new ErrorApp(
          409,
          'CLIENTE_ARCHIVADO',
          'El cliente está archivado; reactívalo primero.',
        );
      }

      const ahora = new Date();
      const venceEn = e.vence
        ? new Date(`${e.vence}T23:59:59Z`)
        : sumarDuracion(ahora, e.meses ?? 1, 'mes');
      const periodos = e.vence ? 1 : (e.meses ?? 1);
      // Cliente de la cartera de un revendedor: la suscripción también es suya (él le cobra).
      const { revendedorId } = await tx.cliente.findUniqueOrThrow({
        where: { id: titular.id },
        select: { revendedorId: true },
      });
      const s = await tx.suscripcion.create({
        data: {
          clienteId: titular.id,
          revendedorId,
          planId: plan.id,
          moneda: e.moneda,
          estado: 'activa',
          inicioEn: ahora,
          venceEn,
          creadoPorId: auth.usuario.id,
        },
      });
      const datos = { cuentaId, perfilId, origen: 'alta_perfil' };
      await tx.eventoSuscripcion.createMany({
        data: [
          { suscripcionId: s.id, tipo: 'alta', actorId: auth.usuario.id, datos },
          { suscripcionId: s.id, tipo: 'activacion', actorId: auth.usuario.id, datos },
        ],
      });

      let facturaId: string | null = null;
      if (e.metodoCobroId) {
        const factura = await this.facturacion.emitir(tx, {
          clienteId: titular.id,
          suscripcionId: s.id,
          plan,
          moneda: e.moneda,
          concepto: 'alta',
          actorId: auth.usuario.id,
          periodos,
          precioUnitario: D(e.precio),
        });
        if (factura.estado === 'emitida') {
          await this.pagos.registrarCobrado(
            tx,
            auth.usuario.id,
            factura,
            { metodoCobroId: e.metodoCobroId, referenciaExterna: e.referenciaExterna },
            cliente,
          );
        }
        facturaId = factura.id;
      }

      await this.asignacion.asignarEnTx(tx, auth, cuentaId, perfilId, s.id, cliente);
      if (conMiembro && e.usuarioMiembro) {
        await this.asignacion.guardarMiembro(
          tx,
          perfilId,
          e.usuarioMiembro,
          e.claveMiembro ?? null,
        );
      }

      const total = D(e.precio).mul(periodos);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'suscripcion.creada',
          entidad: 'suscripcion',
          entidadId: s.id,
          despues: {
            origen: 'alta_perfil',
            clienteId: titular.id,
            clienteNuevo: Boolean(e.clienteNuevo),
            planId: plan.id,
            cuentaId,
            perfilId,
            venceEn: venceEn.toISOString(),
            precio: total.toFixed(2),
            moneda: e.moneda,
            facturaId,
            miembro: Boolean(conMiembro && e.usuarioMiembro),
          },
          cliente,
        },
        tx,
      );
      return { clienteId: titular.id, suscripcionId: s.id, facturaId };
    });
    return { ...r, cuenta: await this.cuentas.ver(cuentaId) };
  }

  /**
   * «Cuenta completa» como en el Gestor: un solo cliente toma TODOS los
   * perfiles de una cuenta compartida que esté entera libre. Cada perfil lleva
   * su suscripción (con el mismo vencimiento) y el cobro va en una sola venta
   * por el precio de la cuenta entera, en la primera suscripción.
   */
  async altaCompleta(
    auth: ContextoAuth,
    cuentaId: string,
    e: AltaPerfilEntrada,
    cliente: InfoCliente,
  ): Promise<ResultadoAltaPerfil> {
    const necesita: Permiso[] = [
      'suscripciones.crear',
      ...(e.clienteNuevo ? (['clientes.gestionar'] as const) : []),
      ...(e.metodoCobroId ? (['pagos.gestionar'] as const) : []),
    ];
    const falta = necesita.find((x) => !tienePermiso(auth.usuario.rol, x));
    if (falta) {
      throw new ErrorApp(403, 'SIN_PERMISO', 'Tu rol no permite hacer esta alta completa.');
    }
    if (e.usuarioMiembro || e.claveMiembro) {
      throw new ErrorApp(
        400,
        'DATOS_INVALIDOS',
        'La cuenta completa entra con los datos de la cuenta.',
        { usuarioMiembro: ['La cuenta completa entra con los datos de la cuenta.'] },
      );
    }
    const r = await this.prisma.$transaction(async (tx) => {
      // Se bloquean todos los perfiles de la cuenta: nadie más los toma mientras tanto.
      await tx.$queryRaw`SELECT id FROM perfiles_cuenta WHERE cuenta_id = ${cuentaId}::uuid FOR UPDATE`;
      const cuenta = await tx.cuentaServicio.findUnique({
        where: { id: cuentaId },
        select: {
          servicioId: true,
          estado: true,
          modo: true,
          servicio: { select: { nombre: true } },
          perfiles: {
            select: { id: true, numero: true, estado: true },
            orderBy: { numero: 'asc' },
          },
        },
      });
      if (!cuenta) throw new ErrorApp(404, 'NO_ENCONTRADO', 'La cuenta no existe.');
      if (cuenta.estado !== 'activa') {
        throw new ErrorApp(409, 'CUENTA_NO_ACTIVA', 'Solo se venden cuentas activas.');
      }
      if (tipoPlataforma(cuenta.servicio.nombre) !== 'perfiles') {
        throw new ErrorApp(
          409,
          'NO_ES_DE_PERFILES',
          'La cuenta completa es para plataformas que se venden por perfiles.',
        );
      }
      if (esCuentaIndividual(cuenta.modo, cuenta.perfiles.length)) {
        throw new ErrorApp(
          409,
          'CUENTA_INDIVIDUAL',
          'Esta es una cuenta individual: véndela con la opción «Individual».',
        );
      }
      const ocupados = cuenta.perfiles.filter(
        (p) => p.estado !== 'libre' && p.estado !== 'respaldo',
      );
      if (ocupados.length > 0) {
        throw new ErrorApp(
          409,
          'PERFIL_NO_LIBRE',
          `La cuenta no está entera libre: ${ocupados.length === 1 ? 'el perfil' : 'los perfiles'} ${ocupados.map((p) => p.numero).join(', ')} ${ocupados.length === 1 ? 'está ocupado' : 'están ocupados'}.`,
        );
      }

      const plan = await this.suscripciones.planContratable(tx, auth, e.planId);
      if (plan.servicioId !== cuenta.servicioId) {
        throw new ErrorApp(409, 'OTRO_SERVICIO', 'Ese plan es de otro servicio.');
      }
      if (plan.tipo !== 'suscripcion') {
        throw new ErrorApp(409, 'PLAN_NO_DISPONIBLE', 'Elige un plan de suscripción.');
      }

      const titular = e.clienteNuevo
        ? await this.clientes.crearEnTx(
            tx,
            auth,
            { ...e.clienteNuevo, aceptaWhatsapp: e.clienteNuevo.aceptaWhatsapp ?? false },
            cliente,
          )
        : await this.clientes.exigirAlcance(auth, e.clienteId ?? '', tx);
      if (titular.estado !== 'activo') {
        throw new ErrorApp(
          409,
          'CLIENTE_ARCHIVADO',
          'El cliente está archivado; reactívalo primero.',
        );
      }

      const ahora = new Date();
      const venceEn = e.vence
        ? new Date(`${e.vence}T23:59:59Z`)
        : sumarDuracion(ahora, e.meses ?? 1, 'mes');
      const periodos = e.vence ? 1 : (e.meses ?? 1);
      const { revendedorId } = await tx.cliente.findUniqueOrThrow({
        where: { id: titular.id },
        select: { revendedorId: true },
      });

      const suscripcionIds: string[] = [];
      let facturaId: string | null = null;
      for (const [i, p] of cuenta.perfiles.entries()) {
        const s = await tx.suscripcion.create({
          data: {
            clienteId: titular.id,
            revendedorId,
            planId: plan.id,
            moneda: e.moneda,
            estado: 'activa',
            inicioEn: ahora,
            venceEn,
            creadoPorId: auth.usuario.id,
          },
        });
        suscripcionIds.push(s.id);
        const datos = { cuentaId, perfilId: p.id, origen: 'alta_cuenta_completa' };
        await tx.eventoSuscripcion.createMany({
          data: [
            { suscripcionId: s.id, tipo: 'alta', actorId: auth.usuario.id, datos },
            { suscripcionId: s.id, tipo: 'activacion', actorId: auth.usuario.id, datos },
          ],
        });
        // Una sola venta por la cuenta entera (en Caja y Balance entra una vez).
        if (i === 0 && e.metodoCobroId) {
          const factura = await this.facturacion.emitir(tx, {
            clienteId: titular.id,
            suscripcionId: s.id,
            plan,
            moneda: e.moneda,
            concepto: 'alta',
            actorId: auth.usuario.id,
            periodos,
            precioUnitario: D(e.precio),
          });
          if (factura.estado === 'emitida') {
            await this.pagos.registrarCobrado(
              tx,
              auth.usuario.id,
              factura,
              { metodoCobroId: e.metodoCobroId, referenciaExterna: e.referenciaExterna },
              cliente,
            );
          }
          facturaId = factura.id;
        }
        await this.asignacion.asignarEnTx(tx, auth, cuentaId, p.id, s.id, cliente);
      }

      const total = D(e.precio).mul(periodos);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'suscripcion.creada',
          entidad: 'cuenta_servicio',
          entidadId: cuentaId,
          despues: {
            origen: 'alta_cuenta_completa',
            clienteId: titular.id,
            clienteNuevo: Boolean(e.clienteNuevo),
            planId: plan.id,
            cuentaId,
            perfiles: cuenta.perfiles.length,
            suscripcionIds,
            venceEn: venceEn.toISOString(),
            precio: total.toFixed(2),
            moneda: e.moneda,
            facturaId,
          },
          cliente,
        },
        tx,
      );
      return { clienteId: titular.id, suscripcionId: suscripcionIds[0]!, facturaId };
    });
    return { ...r, cuenta: await this.cuentas.ver(cuentaId) };
  }
}
