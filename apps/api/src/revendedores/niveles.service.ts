import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@nv/db';
import type {
  ActualizarNivelRevendedorEntrada,
  GananciasRevendedor,
  NivelPublico,
  NivelRevendedorEntrada,
  PrecioMayoristaEntrada,
  TablaPreciosMayoristas,
} from '@nv/shared';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import type { ContextoAuth, InfoCliente } from '../comun/contexto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { esUnicoDuplicado } from '../comun/formato.js';
import { PRISMA } from '../comun/tokens.js';
import { D } from '../dinero/dinero.js';
import { nivelPublico } from './presentacion.js';

/**
 * Un plan se vende a revendedores si él, su servicio y su proveedor están
 * activos, está marcado como revendible y el acuerdo con el proveedor permite
 * la reventa.
 */
export const planRevendible: Prisma.PlanWhereInput = {
  activo: true,
  revendible: true,
  servicio: { activo: true, proveedor: { activo: true, permiteReventa: true } },
};

const CON_CONTEO = { _count: { select: { revendedores: true } } } as const;

/** Niveles comerciales y su tabla de precios mayoristas (solo administración). */
@Injectable()
export class NivelesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(AuditoriaService) private readonly auditoria: AuditoriaService,
  ) {}

  async listar(): Promise<NivelPublico[]> {
    const [filas, descuentos] = await Promise.all([
      this.prisma.nivelRevendedor.findMany({
        include: CON_CONTEO,
        orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
      }),
      // Cuánto menos paga el nivel que el público, en promedio, en los planes activos.
      this.prisma.$queryRaw<{ nivel_id: string; descuento: number | null }[]>`
        SELECT pm.nivel_id, ROUND(AVG((p.precio_usd - pm.precio_usd) / p.precio_usd * 100))::int AS descuento
        FROM precios_mayoristas pm JOIN planes p ON p.id = pm.plan_id
        WHERE p.activo AND p.precio_usd > 0
        GROUP BY pm.nivel_id`,
    ]);
    const porNivel = new Map(descuentos.map((d) => [d.nivel_id, d.descuento]));
    return filas.map((n) => nivelPublico(n, porNivel.get(n.id) ?? null));
  }

  async crear(
    auth: ContextoAuth,
    e: NivelRevendedorEntrada,
    cliente: InfoCliente,
  ): Promise<NivelPublico> {
    return this.guardar(async (tx) => {
      const n = await tx.nivelRevendedor.create({
        data: { ...e, descripcion: e.descripcion ?? null, requisito: e.requisito ?? null },
        include: CON_CONTEO,
      });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'nivel_revendedor.creado',
          entidad: 'nivel_revendedor',
          entidadId: n.id,
          despues: {
            nombre: n.nombre,
            orden: n.orden,
            activo: n.activo,
            creditoUsd: n.creditoUsd.toFixed(2),
            creditoDias: n.creditoDias,
          },
          cliente,
        },
        tx,
      );
      return nivelPublico(n);
    });
  }

  async actualizar(
    auth: ContextoAuth,
    id: string,
    e: ActualizarNivelRevendedorEntrada,
    cliente: InfoCliente,
  ): Promise<NivelPublico> {
    return this.guardar(async (tx) => {
      const antes = await tx.nivelRevendedor.findUnique({ where: { id } });
      if (!antes) throw Errores.noEncontrado('El nivel');
      const n = await tx.nivelRevendedor.update({ where: { id }, data: e, include: CON_CONTEO });
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'nivel_revendedor.actualizado',
          entidad: 'nivel_revendedor',
          entidadId: id,
          antes: {
            nombre: antes.nombre,
            descripcion: antes.descripcion,
            requisito: antes.requisito,
            beneficios: antes.beneficios,
            orden: antes.orden,
            activo: antes.activo,
            creditoUsd: antes.creditoUsd.toFixed(2),
            creditoDias: antes.creditoDias,
          },
          despues: e as Prisma.InputJsonObject,
          cliente,
        },
        tx,
      );
      return nivelPublico(n);
    });
  }

  /** Planes revendibles con su precio para cada nivel. */
  /** Lo que gana un revendedor en cada nivel, para la página pública. */
  async ganancias(): Promise<GananciasRevendedor> {
    const nivelActivo = { nivel: { activo: true } };
    const [niveles, planes] = await Promise.all([
      this.prisma.nivelRevendedor.findMany({
        where: { activo: true },
        select: { id: true, nombre: true, descripcion: true, requisito: true, beneficios: true },
        orderBy: [{ orden: 'asc' }, { nombre: 'asc' }],
      }),
      this.prisma.plan.findMany({
        where: { ...planRevendible, visible: true, preciosMayoristas: { some: nivelActivo } },
        include: {
          servicio: { select: { nombre: true, slug: true } },
          preciosMayoristas: { where: nivelActivo, select: { nivelId: true, precioUsd: true } },
        },
        orderBy: [{ servicio: { nombre: 'asc' } }, { orden: 'asc' }, { precioUsd: 'asc' }],
      }),
    ]);
    const filas = planes.map((p) => ({
      id: p.id,
      nombre: p.nombre,
      servicio: p.servicio,
      duracionCantidad: p.duracionCantidad,
      duracionUnidad: p.duracionUnidad,
      precioPublicoUsd: p.precioUsd.toFixed(2),
      porNivel: Object.fromEntries(
        niveles.map((n) => {
          const m = p.preciosMayoristas.find((x) => x.nivelId === n.id);
          if (!m) return [n.id, null];
          const ganancia = p.precioUsd.sub(m.precioUsd);
          return [
            n.id,
            {
              precioUsd: m.precioUsd.toFixed(2),
              gananciaUsd: ganancia.toFixed(2),
              margen: p.precioUsd.isZero()
                ? 0
                : ganancia.div(p.precioUsd).mul(100).toDecimalPlaces(0).toNumber(),
            },
          ];
        }),
      ),
    }));
    // Margen promedio de cada nivel sobre los planes que tiene con precio.
    const margenDe = (id: string) => {
      const m = filas.map((f) => f.porNivel[id]?.margen).filter((x) => x !== undefined);
      return m.length ? Math.round(m.reduce((a, b) => a + b, 0) / m.length) : null;
    };
    return {
      niveles: niveles.map((n) => ({ ...n, margenPromedio: margenDe(n.id) })),
      planes: filas,
    };
  }

  async tabla(): Promise<TablaPreciosMayoristas> {
    const [niveles, planes, bloqueados] = await Promise.all([
      this.listar(),
      this.prisma.plan.findMany({
        where: {
          revendible: true,
          servicio: { proveedor: { permiteReventa: true } },
        },
        include: {
          servicio: { select: { nombre: true } },
          preciosMayoristas: { select: { nivelId: true, precioUsd: true } },
        },
        orderBy: [{ activo: 'desc' }, { orden: 'asc' }, { nombre: 'asc' }],
      }),
      this.prisma.plan.findMany({
        where: { revendible: true, servicio: { proveedor: { permiteReventa: false } } },
        select: {
          id: true,
          nombre: true,
          servicio: { select: { nombre: true, proveedor: { select: { nombre: true } } } },
        },
        orderBy: { nombre: 'asc' },
      }),
    ]);
    return {
      niveles,
      planes: planes.map((p) => ({
        id: p.id,
        nombre: p.nombre,
        servicio: p.servicio.nombre,
        precioUsd: p.precioUsd.toFixed(2),
        costoUsd: p.costoUsd?.toFixed(2) ?? null,
        activo: p.activo,
        precios: Object.fromEntries(
          niveles.map((n) => [
            n.id,
            p.preciosMayoristas.find((m) => m.nivelId === n.id)?.precioUsd.toFixed(2) ?? null,
          ]),
        ),
      })),
      bloqueadosPorProveedor: bloqueados.map((p) => ({
        id: p.id,
        nombre: p.nombre,
        servicio: p.servicio.nombre,
        proveedor: p.servicio.proveedor.nombre,
      })),
    };
  }

  /**
   * Fija (o quita, con `null`) el precio de un plan para un nivel. Solo planes
   * revendibles de proveedores que permiten la reventa, y nunca por debajo del
   * costo del plan.
   */
  async fijarPrecio(
    auth: ContextoAuth,
    e: PrecioMayoristaEntrada,
    cliente: InfoCliente,
  ): Promise<{ planId: string; nivelId: string; precioUsd: string | null }> {
    return this.prisma.$transaction(async (tx) => {
      // Serializa con los cambios de costo del plan.
      await tx.$queryRaw`SELECT id FROM planes WHERE id = ${e.planId}::uuid FOR UPDATE`;
      const plan = await tx.plan.findUnique({
        where: { id: e.planId },
        include: { servicio: { select: { proveedor: { select: { permiteReventa: true } } } } },
      });
      if (!plan) throw Errores.noEncontrado('El plan');
      if (!(await tx.nivelRevendedor.findUnique({ where: { id: e.nivelId } }))) {
        throw Errores.noEncontrado('El nivel');
      }
      const actual = await tx.precioMayorista.findUnique({
        where: { planId_nivelId: { planId: e.planId, nivelId: e.nivelId } },
      });
      if (e.precioUsd === null) {
        if (actual) await tx.precioMayorista.delete({ where: { id: actual.id } });
      } else {
        if (!plan.revendible || !plan.servicio.proveedor.permiteReventa) {
          throw new ErrorApp(
            409,
            'PLAN_NO_REVENDIBLE',
            plan.revendible
              ? 'El acuerdo con el proveedor de este plan no permite revenderlo.'
              : 'Marca primero el plan como revendible en el catálogo.',
          );
        }
        const precio = D(e.precioUsd);
        if (plan.costoUsd && precio.lt(plan.costoUsd)) {
          throw new ErrorApp(
            409,
            'PRECIO_BAJO_COSTO',
            `El precio mayorista no puede ser menor que el costo del plan (${plan.costoUsd.toFixed(2)} USD).`,
            { precioUsd: [`Mínimo ${plan.costoUsd.toFixed(2)} USD, el costo del plan.`] },
          );
        }
        await tx.precioMayorista.upsert({
          where: { planId_nivelId: { planId: e.planId, nivelId: e.nivelId } },
          update: { precioUsd: precio, actualizadoPorId: auth.usuario.id },
          create: {
            planId: e.planId,
            nivelId: e.nivelId,
            precioUsd: precio,
            actualizadoPorId: auth.usuario.id,
          },
        });
      }
      const nuevo = e.precioUsd === null ? null : D(e.precioUsd).toFixed(2);
      await this.auditoria.registrar(
        {
          actorId: auth.usuario.id,
          accion: 'precio_mayorista.fijado',
          entidad: 'plan',
          entidadId: e.planId,
          antes: { nivelId: e.nivelId, precioUsd: actual?.precioUsd.toFixed(2) ?? null },
          despues: { nivelId: e.nivelId, precioUsd: nuevo },
          cliente,
        },
        tx,
      );
      return { planId: e.planId, nivelId: e.nivelId, precioUsd: nuevo };
    });
  }

  private async guardar<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(fn);
    } catch (e) {
      if (esUnicoDuplicado(e)) {
        throw new ErrorApp(409, 'DUPLICADO', 'Ya existe un nivel con ese nombre.', {
          nombre: ['Ya existe un nivel con ese nombre.'],
        });
      }
      throw e;
    }
  }
}
