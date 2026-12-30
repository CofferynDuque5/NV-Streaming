// Sin 'use client': lo usan las páginas (servidor) y los formularios de compra.
import { type CreditoRevendedorPublico, horaTexto } from '@nv/shared';
import { CreditCard } from 'lucide-react';
import Link from 'next/link';
import { Aviso, claseEnlace } from '@/componentes/cliente/piezas-cuenta';
import { diasHasta, fechaLarga, usd } from './panel';

/** Los campos del crédito que hacen falta al comprar. */
export type CreditoCompra = CreditoRevendedorPublico | null;

/** «30 de enero a las 10 p. m.»: día y hora exactos en que se cortan las cuentas. */
export const limiteCredito = (c: CreditoRevendedorPublico) =>
  `${fechaLarga(c.venceEn ?? c.venceSiUsaHoy)} a las ${horaTexto(c.hora)}`;

/** ¿Su crédito alcanza para lo que le falta de saldo? La API lo vuelve a comprobar. */
export const cubreCredito = (c: CreditoCompra, faltaUsd: number): c is CreditoRevendedorPublico =>
  c?.situacion === 'abierta' && faltaUsd > 0 && Number(c.disponibleUsd) >= faltaUsd;

/** Qué cuentas se cortan si no paga, para decirlo igual en todas partes. */
export const queSeCorta = (c: CreditoRevendedorPublico) =>
  c.alcance === 'todas'
    ? 'todas las cuentas de tus clientes'
    : 'las cuentas que compraste con crédito';

/**
 * Lo que debe y hasta cuándo, en todo el panel. Con `completo` (el inicio) también cuenta
 * que tiene un crédito por aceptar.
 */
export function AvisoCredito({
  credito: c,
  completo = false,
}: {
  credito: CreditoCompra;
  completo?: boolean;
}) {
  if (!c) return null;
  const ir = (texto: string) => (
    <Link href="/revendedor/saldo#credito" className={claseEnlace}>
      {texto}
    </Link>
  );
  const icono = <CreditCard className="size-4" aria-hidden="true" />;
  if (c.situacion === 'vencida') {
    return (
      <Aviso
        tono="peligro"
        icono={icono}
        titulo={`Tu crédito venció: debes ${usd(c.deudaUsd)}`}
        accion={ir('Pagar')}
      >
        {c.cuentasCortadas > 0
          ? 'Cortamos las cuentas por falta de pago. Paga todo y se reactivan las que sigan vigentes.'
          : `Paga ahora: se cortan ${queSeCorta(c)}.`}
      </Aviso>
    );
  }
  if (Number(c.deudaUsd) > 0 && c.venceEn) {
    return (
      <Aviso
        tono={diasHasta(c.venceEn) <= 3 ? 'peligro' : 'aviso'}
        icono={icono}
        titulo={`Debes ${usd(c.deudaUsd)} de tu crédito`}
        accion={ir('Pagar')}
      >
        Paga antes del {limiteCredito(c)} (hora de Venezuela). Si no, se cortan de inmediato{' '}
        {queSeCorta(c)}.
      </Aviso>
    );
  }
  if (completo && c.situacion === 'por_aceptar') {
    return (
      <Aviso
        tono="cian"
        icono={icono}
        titulo={`Tienes un crédito de hasta ${usd(c.limiteUsd)}`}
        accion={ir('Ver condiciones')}
      >
        Compra sin saldo y paga en {c.dias} días como máximo.
      </Aviso>
    );
  }
  return null;
}
