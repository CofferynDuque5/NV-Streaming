'use client';

import { type CreditoRevendedorPublico, horaTexto, type SituacionCredito } from '@nv/shared';
import { type FormEvent, useState } from 'react';
import { Boton } from '@/componentes/ui/boton';
import { Insignia } from '@/componentes/ui/insignia';
import { AreaTexto } from '@/componentes/ui/selector';
import type { TonoInsignia } from '@/lib/estados';
import { formatearFecha, formatearMonto } from '@/lib/formato';
import { ErrorGeneral, textoDe, useAccion } from './piezas';

const SITUACION: Record<SituacionCredito, [string, TonoInsignia]> = {
  no_ofrecida: ['Sin crédito', 'neutro'],
  bloqueada: ['Bloqueado', 'peligro'],
  por_aceptar: ['Sin aceptar', 'marca'],
  abierta: ['Abierto', 'exito'],
  vencida: ['Vencido', 'peligro'],
};

/** Crédito de un revendedor en su ficha: lo que debe, cuándo se corta y bloquearlo. */
export function CreditoDeRevendedor({
  revendedorId,
  credito: c,
  creditoNivelUsd,
  editable,
}: {
  revendedorId: string;
  credito: CreditoRevendedorPublico;
  /** Crédito configurado en su nivel; null sin nivel. */
  creditoNivelUsd: string | null;
  editable: boolean;
}) {
  const [bloqueando, setBloqueando] = useState(false);
  const { cargando, error, campos, ejecutar, limpiar } = useAccion();
  const [texto, tono] = SITUACION[c.situacion];
  const bloqueado = c.motivoBloqueo !== null || c.situacion === 'bloqueada';
  const ruta = `/revendedores/${revendedorId}/credito/bloqueo`;
  const usd = (v: string) => formatearMonto(v, 'USD');

  async function bloquear(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const motivo = textoDe(new FormData(e.currentTarget), 'motivo') ?? '';
    if (await ejecutar('PUT', ruta, { bloqueado: true, motivo })) setBloqueando(false);
  }

  const datos: [string, string][] = [
    ['Debe', usd(c.deudaUsd)],
    ['Límite', `${usd(c.limiteUsd)} · ${c.dias} días`],
    [
      'Se corta',
      c.venceEn ? `${formatearFecha(c.venceEn)}, ${horaTexto(c.hora)}` : 'Aún no lo usa',
    ],
    ['Qué se corta', c.alcance === 'todas' ? 'Todas sus cuentas' : 'Lo comprado a crédito'],
    ...(c.cuentasCortadas > 0
      ? [['Cuentas cortadas', String(c.cuentasCortadas)] as [string, string]]
      : []),
  ];

  return (
    <div className="grid gap-4 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-center gap-2">
        <Insignia tono={tono}>{texto}</Insignia>
        {bloqueado && c.situacion !== 'bloqueada' && <Insignia tono="peligro">Bloqueado</Insignia>}
      </div>
      {c.situacion === 'no_ofrecida' ? (
        <p className="text-sm text-tinta-suave">
          {Number(creditoNivelUsd ?? 0) > 0
            ? 'Su nivel tiene crédito, pero no se ofrece: revisa que esté aprobado y enciende «Línea de crédito de revendedores» en Automatizaciones.'
            : 'Su nivel no tiene crédito. Ponle monto y días al nivel para ofrecérselo.'}
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-3 text-sm">
          {datos.map(([k, v]) => (
            <div key={k} className="grid gap-0.5">
              <dt className="text-xs text-tinta-tenue">{k}</dt>
              <dd className="tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {c.motivoBloqueo && <p className="text-sm">Motivo del bloqueo: {c.motivoBloqueo}</p>}
      {!bloqueando && <ErrorGeneral error={error} />}
      {editable && !bloqueando && (
        <>
          {bloqueado ? (
            <Boton
              tamano="sm"
              variante="secundario"
              className="justify-self-start"
              cargando={cargando}
              onClick={() => void ejecutar('PUT', ruta, { bloqueado: false })}
            >
              Permitir crédito
            </Boton>
          ) : (
            <Boton
              tamano="sm"
              variante="secundario"
              className="justify-self-start"
              onClick={() => {
                limpiar();
                setBloqueando(true);
              }}
            >
              Bloquear crédito
            </Boton>
          )}
        </>
      )}
      {bloqueando && (
        <form onSubmit={(e) => void bloquear(e)} className="grid gap-3" noValidate>
          <AreaTexto
            etiqueta="Motivo"
            name="motivo"
            rows={2}
            maxLength={300}
            autoFocus
            ayuda="Lo verá el revendedor. No corta nada: solo deja de comprar a crédito."
            error={campos.motivo}
          />
          <ErrorGeneral error={error} />
          <div className="flex flex-wrap gap-2">
            <Boton type="submit" tamano="sm" variante="peligro" cargando={cargando}>
              Bloquear
            </Boton>
            <Boton tamano="sm" variante="fantasma" onClick={() => setBloqueando(false)}>
              Cancelar
            </Boton>
          </div>
        </form>
      )}
    </div>
  );
}
