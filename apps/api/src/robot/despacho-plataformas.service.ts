import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient, TareaRobot } from '@nv/db';
import type { PlataformaRobot } from '@nv/shared';
import type { ContextoAuth } from '../comun/contexto.js';
import { Cifrador } from '../comun/cripto.js';
import { ErrorApp, Errores } from '../comun/errores.js';
import { PRISMA } from '../comun/tokens.js';
import { inicioDiaCaracas } from '../automatizaciones/horario.js';
import { CortesService } from '../suscripciones/cortes.service.js';
import {
  contextoClave,
  contextoClaveMiembro,
  contextoMiembro,
  contextoPin,
} from '../cuentas/cuentas-comun.js';
import { claveCorte } from './leer-plataformas.js';
import type { DatosTarea } from './hacer-tarea.js';
import { corteConClave } from './robot-comun.js';

/** Lo que cada plataforma necesita para cortar a un cliente o unirlo a un plan. */
@Injectable()
export class DespachoPlataformasService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(CortesService) private readonly cortes: CortesService,
  ) {}

  /**
   * Datos para cortar a un cliente: el PIN nuevo (el pedido o uno al azar, distinto del
   * que tenía) y el nombre «Perfil N» con el número del perfil en el panel.
   */
  async datosCorte(
    cuentaId: string,
    e: { perfilId: string; pin?: string },
    plataforma: PlataformaRobot,
    tareaId: string,
  ): Promise<{ pin: string; nombre: string } | { clave: string; claveAnterior?: string }> {
    if (corteConClave(plataforma))
      return this.datosCorteSpotify(cuentaId, e.perfilId, tareaId, plataforma);
    const p = await this.prisma.perfilCuenta.findFirst({
      where: { id: e.perfilId, cuentaId },
      select: {
        id: true,
        numero: true,
        pinCifrado: true,
        suscripcion: { select: { venceEn: true } },
      },
    });
    if (!p) throw Errores.noEncontrado('El perfil');
    // El robot corta por vencimiento: a un cliente al día no se le toca (desde Cobros, con motivo).
    if (
      p.suscripcion &&
      (!p.suscripcion.venceEn || p.suscripcion.venceEn >= inicioDiaCaracas(new Date(), 1))
    ) {
      throw new ErrorApp(
        409,
        'NO_VENCE',
        'Ese cliente todavía no vence. Si lo quieres cortar antes, hazlo desde Cobros con el motivo.',
      );
    }
    const viejo = p.pinCifrado ? this.cifrador.descifrar(p.pinCifrado, contextoPin(p.id)) : null;
    let pin = e.pin ?? '';
    // Prime Video usa PIN de 5 cifras; las demás, de 4.
    const largo = plataforma === 'prime' ? 5 : 4;
    const valido = new RegExp(`^\\d{${largo}}$`);
    while (!valido.test(pin) || pin === viejo)
      pin = String(randomInt(10 ** largo)).padStart(largo, '0');
    return { pin, nombre: `Perfil ${p.numero}` };
  }

  /**
   * Corte de Spotify (como pide Nathan): PRIMERO el panel corta al cliente con «Nueva
   * contraseña» (cupo libre, suscripción suspendida, la clave queda cifrada en la cuenta) y
   * DESPUÉS NV ACCESS pone esa misma clave en Spotify con el enlace de restablecer.
   * Así la clave nunca se pierde: si el robot falla, está en la cuenta y, al pedir otra vez
   * «Cortar cliente» en ese cupo, el robot vuelve a intentar con la misma.
   */
  private async datosCorteSpotify(
    cuentaId: string,
    perfilId: string,
    tareaId: string,
    plataforma: PlataformaRobot = 'spotify',
  ): Promise<{ clave: string; claveAnterior?: string }> {
    const p = await this.prisma.perfilCuenta.findFirst({
      where: { id: perfilId, cuentaId },
      select: {
        numero: true,
        usuarioMiembroCifrado: true,
        cuenta: { select: { modo: true, claveCifrada: true } },
        suscripcion: { select: { venceEn: true, estado: true } },
      },
    });
    if (!p) throw Errores.noEncontrado('El cupo');
    // Un miembro con su propio correo se corta cambiando SU clave, no la de esta cuenta.
    if (p.numero !== 1 && p.cuenta.modo !== 'completa' && p.usuarioMiembroCifrado) {
      throw new ErrorApp(
        409,
        'MIEMBRO_CON_CORREO',
        'Ese cupo es de un miembro con su propio correo. Por ahora el robot solo corta cupos que usan el correo de esta cuenta.',
      );
    }
    if (!p.suscripcion) {
      // ¿Reintento? El panel ya cortó y el robot no llegó a ponerla en Spotify.
      const ultimo = await this.prisma.tareaRobot.findFirst({
        where: { cuentaId, perfilId, plataforma, tipo: 'cortar_cliente' },
        orderBy: { creadoEn: 'desc' },
        select: { estado: true },
      });
      if (ultimo && (ultimo.estado === 'error' || ultimo.estado === 'cancelada')) {
        return {
          clave: this.cifrador.descifrar(p.cuenta.claveCifrada, contextoClave(cuentaId)),
        };
      }
      throw new ErrorApp(409, 'SIN_CLIENTE', 'Ese cupo no tiene ningún cliente para cortar.');
    }
    if (!p.suscripcion.venceEn || p.suscripcion.venceEn >= inicioDiaCaracas(new Date(), 1)) {
      throw new ErrorApp(
        409,
        'NO_VENCE',
        'Ese cliente todavía no vence. Si lo quieres cortar antes, hazlo desde Cobros con el motivo.',
      );
    }
    const clave = claveCorte((n) => randomInt(n));
    // Apple TV y ChatGPT entran a la web antes de cambiarla: si el código no llega, usan la
    // clave de antes (el panel guarda la nueva al cortar, antes de que el robot entre).
    const claveAnterior =
      plataforma === 'apple' || plataforma === 'chatgpt'
        ? this.cifrador.descifrar(p.cuenta.claveCifrada, contextoClave(cuentaId))
        : undefined;
    const porque = await this.cortarEnPanel(
      { id: tareaId, cuentaId, perfilId },
      { nuevaClave: clave },
    );
    if (porque) throw new ErrorApp(409, 'CORTE_PANEL', `No se pudo cortar en el panel: ${porque}`);
    return claveAnterior ? { clave, claveAnterior } : { clave };
  }

  /**
   * El corte del panel con «Nueva contraseña» (cupo libre, suscripción suspendida, la cuenta
   * guarda la clave y avisa a los demás). Devuelve null si se cortó, o por qué no.
   */
  async cortarEnPanel(
    t: Pick<TareaRobot, 'id' | 'cuentaId' | 'perfilId'>,
    datos: { nuevaClave?: string; nuevoPin?: string },
  ): Promise<string | null> {
    const p = t.perfilId
      ? await this.prisma.perfilCuenta.findFirst({
          where: { id: t.perfilId, cuentaId: t.cuentaId },
          select: { suscripcion: { select: { id: true } } },
        })
      : null;
    if (!p?.suscripcion) return 'El cupo ya no tenía cliente en el panel.';
    // El robot actúa como el equipo (sin usuario): la auditoría queda sin actor.
    const auth = {
      usuario: { id: null, rol: 'admin' },
      sesion: null,
      pendiente: null,
    } as unknown as ContextoAuth;
    try {
      await this.cortes.cortar(auth, p.suscripcion.id, datos, {
        ip: null,
        agenteUsuario: 'NV ACCESS (robot)',
        idPeticion: t.id,
      });
      return null;
    } catch (err) {
      return err instanceof ErrorApp ? err.message : 'No se pudo cortar en el panel.';
    }
  }

  /**
   * «Unir al plan» (activar o reactivar en Spotify): el robot entra a la cuenta del cliente
   * con el correo y la clave de miembro de ese cupo y la une al plan de esta principal.
   */
  async datosUnirPlan(
    cuentaId: string,
    perfilId: string,
    plataforma: PlataformaRobot,
  ): Promise<DatosTarea> {
    if (plataforma !== 'spotify') {
      throw new ErrorApp(409, 'SOLO_SPOTIFY', 'Unir al plan es solo para Spotify.');
    }
    const p = await this.prisma.perfilCuenta.findFirst({
      where: { id: perfilId, cuentaId },
      select: {
        id: true,
        numero: true,
        usuarioMiembroCifrado: true,
        claveMiembroCifrada: true,
        cuenta: { select: { modo: true } },
        suscripcion: { select: { cliente: { select: { nombre: true } } } },
      },
    });
    if (!p) throw Errores.noEncontrado('El cupo');
    if (p.numero === 1 || p.cuenta.modo === 'completa') {
      throw new ErrorApp(
        409,
        'NO_ES_MIEMBRO',
        'Ese cupo no es un miembro del plan: el cupo 1 es la cuenta principal.',
      );
    }
    if (!p.usuarioMiembroCifrado || !p.claveMiembroCifrada) {
      throw new ErrorApp(
        409,
        'SIN_DATOS_MIEMBRO',
        'Ese cupo no tiene guardados el correo y la contraseña de la cuenta Spotify del cliente. Ponlos en el cupo y vuelve a pedirlo.',
      );
    }
    const cliente = p.suscripcion?.cliente?.nombre?.trim();
    return {
      miembroCorreo: this.cifrador.descifrar(p.usuarioMiembroCifrado, contextoMiembro(p.id)).trim(),
      miembroClave: this.cifrador.descifrar(p.claveMiembroCifrada, contextoClaveMiembro(p.id)),
      ...(cliente ? { cliente: cliente.slice(0, 60) } : {}),
    };
  }
}
