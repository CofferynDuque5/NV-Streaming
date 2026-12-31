import type { CreditoRevendedor, Revendedor } from '@nv/db';
import type { AuditoriaService } from '../auditoria/auditoria.service.js';
import { descartarAvisosDeEntidad } from '../avisos/salidas-whatsapp.js';
import { interpretar } from '../automatizaciones/configuracion.service.js';
import { inicioDiaCaracas } from '../automatizaciones/horario.js';
import { encolarTrabajo } from '../automatizaciones/trabajos.js';
import type { InfoCliente } from '../comun/contexto.js';
import { ErrorApp } from '../comun/errores.js';
import { D, type Dec } from '../dinero/dinero.js';
import { moverSaldo, type Tx, usd } from './libro-mayor.js';

/**
 * Reglas del crédito de un revendedor. El saldo nunca queda en negativo: lo que NV presta
 * entra al libro mayor como «credito» justo antes de la compra y lo que se debe vive en
 * `creditos_revendedor`. Todo exige la fila del revendedor bloqueada.
 */
export const TRABAJO_CREDITO_SALDADO = 'credito.saldado';

export const deudaDe = (c: Pick<CreditoRevendedor, 'usadoUsd' | 'pagadoUsd'>): Dec =>
  c.usadoUsd.sub(c.pagadoUsd);

/** Último instante para pagar si el plazo empieza ahora: el día `dias`, a la hora del corte. */
export const venceCredito = (dias: number, hora: number, ahora: Date): Date =>
  new Date(inicioDiaCaracas(ahora, dias).getTime() + hora * 3600_000);

/** Crédito sin saldar del revendedor (abierto o cortado), si tiene. */
export const creditoSinSaldar = (tx: Tx, revendedorId: string) =>
  tx.creditoRevendedor.findFirst({ where: { revendedorId, estado: { not: 'pagado' } } });

/** ¿Pasó la hora límite de su crédito sin pagarlo? */
export async function creditoVencido(tx: Tx, revendedorId: string, ahora: Date): Promise<boolean> {
  const c = await creditoSinSaldar(tx, revendedorId);
  if (!c || !deudaDe(c).gt(0)) return false;
  return c.estado === 'cortado' || (c.venceEn !== null && c.venceEn <= ahora);
}

/** Comprueba que el crédito cubre `falta` y lo devuelve; si no, dice qué hacer. */
export async function exigirCredito(
  tx: Tx,
  r: Revendedor,
  falta: Dec,
  ahora: Date,
): Promise<CreditoRevendedor> {
  if (r.creditoBloqueado) {
    throw new ErrorApp(
      409,
      'CREDITO_BLOQUEADO',
      `Tu crédito está bloqueado${r.creditoMotivoBloqueo ? `: ${r.creditoMotivoBloqueo}` : ''}. Recarga saldo para comprar o escribe al equipo.`,
    );
  }
  const linea = await tx.automatizacion.findUnique({ where: { tipo: 'corte_credito_revendedor' } });
  const c = await creditoSinSaldar(tx, r.id);
  if (!linea?.activa || !interpretar('corte_credito_revendedor', linea).activa || !c) {
    throw new ErrorApp(
      409,
      'CREDITO_SIN_ACEPTAR',
      'No tienes un crédito abierto. Míralo en «Saldo y recargas» o recarga saldo.',
    );
  }
  if (c.estado !== 'abierto' || (c.venceEn && c.venceEn <= ahora)) {
    throw new ErrorApp(
      409,
      'CREDITO_VENCIDO',
      `El plazo de tu crédito terminó y debes ${usd(deudaDe(c))}. Recarga saldo para pagarlo.`,
    );
  }
  const queda = c.limiteUsd.sub(deudaDe(c));
  if (falta.gt(queda)) {
    throw new ErrorApp(
      409,
      'CREDITO_INSUFICIENTE',
      `Te faltan ${usd(falta)} y te quedan ${usd(queda)} de crédito. Recarga saldo para completar.`,
    );
  }
  return c;
}

/** Pasa al saldo lo que falta para la compra y anota la deuda. Devuelve el crédito usado. */
export async function usarCredito(
  tx: Tx,
  r: Revendedor,
  falta: Dec,
  autorId: string | null,
  ahora: Date,
): Promise<string> {
  const c = await exigirCredito(tx, r, falta, ahora);
  await tx.creditoRevendedor.update({
    where: { id: c.id },
    data: {
      usadoUsd: c.usadoUsd.add(falta),
      venceEn: c.venceEn ?? venceCredito(c.dias, c.horaCorte, ahora),
    },
  });
  await moverSaldo(tx, r, { tipo: 'credito', montoUsd: falta, creditoId: c.id, autorId });
  return c.id;
}

/**
 * Paga el crédito con el saldo que haya. Va después de todo lo que suma saldo. Al quedar en
 * cero se cierra y un trabajo reactiva lo cortado y avisa.
 */
export async function pagarCredito(
  tx: Tx,
  auditoria: AuditoriaService,
  r: Revendedor,
  autorId: string | null,
  cliente?: InfoCliente,
): Promise<Dec> {
  const c = await creditoSinSaldar(tx, r.id);
  const deuda = c ? deudaDe(c) : D(0);
  const paga = r.saldoUsd.lt(deuda) ? r.saldoUsd : deuda;
  if (!c || !paga.gt(0)) return D(0);
  const saldado = paga.equals(deuda);
  await moverSaldo(tx, r, {
    tipo: 'pago_credito',
    montoUsd: paga.neg(),
    creditoId: c.id,
    autorId,
  });
  await tx.creditoRevendedor.update({
    where: { id: c.id },
    data: {
      pagadoUsd: c.pagadoUsd.add(paga),
      ...(saldado ? { estado: 'pagado', pagadoEn: new Date() } : {}),
    },
  });
  await auditoria.registrar(
    {
      actorId: autorId,
      accion: saldado ? 'credito_revendedor.saldado' : 'credito_revendedor.abonado',
      entidad: 'credito_revendedor',
      entidadId: c.id,
      antes: { deudaUsd: deuda.toFixed(2) },
      despues: { pagoUsd: paga.toFixed(2), deudaUsd: deuda.sub(paga).toFixed(2) },
      ...(cliente ? { cliente } : {}),
    },
    tx,
  );
  if (saldado) {
    await descartarAvisosDeEntidad(tx, 'credito_revendedor', c.id);
    await encolarTrabajo(tx, {
      tipo: TRABAJO_CREDITO_SALDADO,
      carga: { creditoId: c.id },
      claveUnica: `credito_saldado:${c.id}`,
    });
  }
  return paga;
}
