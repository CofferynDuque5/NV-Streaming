import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Prisma, type PrismaClient } from '@nv/db';
import { DATOS_ACTIVACION } from '@nv/shared';
import { datosDeServicio } from '../catalogo/catalogo.service.js';
import { Cifrador } from '../comun/cripto.js';
import {
  cifrarDatos,
  PREFIJO_CIFRADO,
  PREFIJO_PRIVADO,
  valoresDeDatos,
} from '../comun/datos-cliente.js';
import { PRISMA } from '../comun/tokens.js';

const LOTE = 200;
const estaCifrado = (v: string) => v.startsWith(PREFIJO_CIFRADO) || v.startsWith(PREFIJO_PRIVADO);

/**
 * Cifra los datos que los clientes dejaron al comprar (correo de su cuenta, ID de
 * jugador…) antes de que se guardaran cifrados. Una migración SQL no puede hacerlo
 * porque la clave no está en la base: se hace al arrancar, en segundo plano y por
 * lotes. Se puede cortar y repetir: solo toca lo que sigue en claro, y si alguien
 * cambia la fila mientras tanto, no la pisa.
 */
@Injectable()
export class ProteccionDatosService implements OnApplicationBootstrap {
  private readonly logger = new Logger('ProteccionDatos');

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
  ) {}

  onApplicationBootstrap(): void {
    void this.cifrarPendientes().then(
      (n) => n > 0 && this.logger.log(`Datos de compra cifrados en ${n} suscripciones.`),
      (e: unknown) =>
        this.logger.error(
          `No se pudieron cifrar los datos de compra antiguos; se reintenta al reiniciar: ${e instanceof Error ? e.message : 'error'}`,
        ),
    );
  }

  /** Devuelve cuántas suscripciones cifró. */
  async cifrarPendientes(): Promise<number> {
    let hechas = 0;
    let desde = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const filas = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT s.id FROM suscripciones s
        WHERE s.id > ${desde}::uuid
          AND jsonb_typeof(s.datos_cliente) = 'object'
          AND EXISTS (
            SELECT 1 FROM jsonb_each(s.datos_cliente) d
            WHERE jsonb_typeof(d.value) = 'string'
              AND NOT starts_with(d.value #>> '{}', ${PREFIJO_CIFRADO})
              AND NOT starts_with(d.value #>> '{}', ${PREFIJO_PRIVADO}))
        ORDER BY s.id LIMIT ${LOTE}`;
      if (filas.length === 0) return hechas;
      for (const { id } of filas) if (await this.cifrarUna(id)) hechas += 1;
      desde = filas.at(-1)!.id;
    }
  }

  private async cifrarUna(id: string): Promise<boolean> {
    const s = await this.prisma.suscripcion.findUnique({
      where: { id },
      select: {
        clienteId: true,
        datosCliente: true,
        plan: { select: { servicio: { select: { datosRequeridos: true } } } },
      },
    });
    if (!s?.datosCliente) return false;
    const pedidos = [...datosDeServicio(s.plan.servicio.datosRequeridos), ...DATOS_ACTIVACION];
    const valores = valoresDeDatos(s.datosCliente);
    const claros = Object.fromEntries(Object.entries(valores).filter(([, v]) => !estaCifrado(v)));
    const { count } = await this.prisma.suscripcion.updateMany({
      where: { id, clienteId: s.clienteId, datosCliente: { equals: s.datosCliente } },
      data: {
        datosCliente: {
          ...(s.datosCliente as Prisma.JsonObject),
          ...cifrarDatos(this.cifrador, s.clienteId, pedidos, claros),
        },
      },
    });
    return count === 1;
  }
}
