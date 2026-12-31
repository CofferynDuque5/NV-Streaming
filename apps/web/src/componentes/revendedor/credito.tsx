'use client';

import {
  type AceptarCreditoEntrada,
  type CreditoRevendedorPublico,
  terminosCredito,
} from '@nv/shared';
import clsx from 'clsx';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { MensajeError } from '@/componentes/cliente/pago';
import { Boton } from '@/componentes/ui/boton';
import { useNotificar } from '@/componentes/ui/notificaciones';
import { Casilla } from '@/componentes/ui/selector';
import { CabeceraTarjeta, Tarjeta } from '@/componentes/ui/tarjeta';
import { type ErrorLlamada, llamarApi } from '@/lib/api-cliente';
import { limiteCredito, queSeCorta } from './credito-piezas';
import { usd } from './panel';

/** «Completar con mi crédito»: se marca en cada compra y dice cuándo se paga y qué se corta. */
export function CasillaCredito({
  credito: c,
  faltaUsd,
  marcada,
  deshabilitada,
  onCambiar,
}: {
  credito: CreditoRevendedorPublico;
  faltaUsd: number;
  marcada: boolean;
  deshabilitada?: boolean;
  onCambiar: (v: boolean) => void;
}) {
  return (
    <Casilla
      checked={marcada}
      disabled={deshabilitada}
      onChange={(e) => onCambiar(e.target.checked)}
      className="rounded-[0.875rem] border border-aviso/35 bg-aviso/[0.06] px-3.5 py-3"
      etiqueta={`Completar ${usd(faltaUsd)} con mi crédito`}
      ayuda={`Si no lo pagas antes del ${limiteCredito(c)}, se cortan ${queSeCorta(c)}.`}
    />
  );
}

/**
 * La línea de crédito en «Saldo y recargas»: condiciones completas antes de aceptar y,
 * ya aceptada, lo que debe, lo que le queda y la fecha y hora exactas para pagar.
 */
export function TarjetaCredito({
  credito: c,
  bloqueo,
}: {
  credito: CreditoRevendedorPublico;
  bloqueo: string | null;
}) {
  const debe = Number(c.deudaUsd) > 0;
  if (c.situacion === 'no_ofrecida') return null;
  if (c.situacion === 'por_aceptar') return <AceptarCredito credito={c} bloqueo={bloqueo} />;

  const vencida = c.situacion === 'vencida';
  const cifras: [string, string, string?][] = [
    ['Debes', usd(c.deudaUsd), vencida ? 'text-peligro' : debe ? 'text-aviso' : undefined],
    ['Te queda por usar', usd(c.disponibleUsd)],
    ['Tu límite', usd(c.limiteUsd)],
  ];
  return (
    <Tarjeta id="credito" className="scroll-mt-24">
      <CabeceraTarjeta
        titulo="Tu línea de crédito"
        descripcion={
          vencida
            ? 'El plazo terminó sin que la pagaras.'
            : c.situacion === 'bloqueada'
              ? 'El equipo la bloqueó: por ahora solo puedes comprar con saldo.'
              : 'Compra sin saldo suficiente y paga después.'
        }
      />
      <div className="grid gap-4 px-5 py-5 sm:px-6">
        <dl className="grid gap-3 min-[30rem]:grid-cols-3">
          {cifras.map(([t, v, tono]) => (
            <div key={t} className="grid gap-0.5">
              <dt className="text-xs text-tinta-suave">{t}</dt>
              <dd className={clsx('font-titulo text-2xl font-extrabold tabular-nums', tono)}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
        {c.situacion === 'bloqueada' && c.motivoBloqueo && (
          <p className="text-sm">Motivo: {c.motivoBloqueo}</p>
        )}
        {debe ? (
          <p
            className={clsx(
              'rounded-[0.875rem] border px-3.5 py-3 text-sm',
              vencida ? 'border-peligro/45 bg-peligro/[0.07]' : 'border-aviso/40 bg-aviso/[0.07]',
            )}
          >
            {vencida ? (
              <>
                Venció el {limiteCredito(c)}{' '}
                {c.cuentasCortadas > 0
                  ? `y se ${c.cuentasCortadas === 1 ? 'cortó 1 cuenta' : `cortaron ${c.cuentasCortadas} cuentas`}. Al pagar todo se reactivan las que sigan vigentes.`
                  : `y se cortan ${queSeCorta(c)}.`}
              </>
            ) : (
              <>
                Paga <b>{usd(c.deudaUsd)}</b> antes del <b>{limiteCredito(c)}</b>, hora de
                Venezuela. Si no, se cortan de inmediato {queSeCorta(c)}.
              </>
            )}{' '}
            Para pagar, recarga aquí abajo: primero eliges el método y te damos el monto.
          </p>
        ) : (
          c.situacion === 'abierta' && (
            <p className="text-sm text-tinta-suave">
              No debes nada. Si lo usas hoy, pagarías antes del {limiteCredito(c)}, hora de
              Venezuela.
            </p>
          )
        )}
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold text-cian">
            Condiciones que aceptaste
          </summary>
          <Terminos credito={c} className="mt-3" />
        </details>
      </div>
    </Tarjeta>
  );
}

function Terminos({
  credito,
  className,
}: {
  credito: CreditoRevendedorPublico;
  className?: string;
}) {
  return (
    <ul className={clsx('grid list-disc gap-2 pl-5 text-sm marker:text-tinta-tenue', className)}>
      {terminosCredito(credito).map((t) => (
        <li key={t}>{t}</li>
      ))}
    </ul>
  );
}

function AceptarCredito({
  credito: c,
  bloqueo,
}: {
  credito: CreditoRevendedorPublico;
  bloqueo: string | null;
}) {
  const router = useRouter();
  const notificar = useNotificar();
  const [acepto, setAcepto] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<ErrorLlamada | null>(null);

  async function aceptar(e: FormEvent) {
    e.preventDefault();
    if (!acepto) return;
    setCargando(true);
    setError(null);
    const cuerpo: AceptarCreditoEntrada = {
      acepto: true,
      limiteUsd: c.limiteUsd,
      dias: c.dias,
      hora: c.hora,
      alcance: c.alcance,
      terminosVersion: c.terminosVersion,
    };
    const r = await llamarApi<CreditoRevendedorPublico>(
      'POST',
      '/revendedor/credito/aceptar',
      cuerpo,
    );
    setCargando(false);
    if (!r.ok) return setError(r.error);
    notificar('Crédito activado: ya puedes usarlo al vender o renovar.');
    router.refresh();
  }

  return (
    <Tarjeta id="credito" className="scroll-mt-24">
      <CabeceraTarjeta
        titulo={`Tienes un crédito de hasta ${usd(c.limiteUsd)}`}
        descripcion="Léelo completo: si no pagas a tiempo se cortan cuentas de tus clientes."
      />
      <form onSubmit={(e) => void aceptar(e)} className="grid gap-4 px-5 py-5 sm:px-6">
        <Terminos credito={c} />
        <p className="rounded-[0.875rem] border border-aviso/40 bg-aviso/[0.07] px-3.5 py-3 text-sm">
          Ejemplo: si lo usas hoy, tienes que pagarlo antes del <b>{limiteCredito(c)}</b>, hora de
          Venezuela.
        </p>
        <Casilla
          checked={acepto}
          disabled={Boolean(bloqueo) || cargando}
          onChange={(e) => setAcepto(e.target.checked)}
          etiqueta="Entiendo que si no pago a tiempo se cortan las cuentas, y acepto"
        />
        {error && <MensajeError error={error} />}
        <Boton
          type="submit"
          variante="secundario"
          className="justify-self-start"
          cargando={cargando}
          disabled={!acepto || Boolean(bloqueo)}
          title={bloqueo ?? undefined}
        >
          Activar mi crédito
        </Boton>
      </form>
    </Tarjeta>
  );
}
