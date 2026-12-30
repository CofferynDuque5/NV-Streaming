'use client';

import { Check, Copy, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

/** Perfiles recién asignados: su botón «Mensaje» se abre solo para enviar los datos. */
export const recienAsignados = new Set<string>();

export function Dialogo({
  titulo,
  icono,
  onCerrar,
  bloquear = false,
  ancho = 'max-w-lg',
  children,
}: {
  titulo: string;
  icono: ReactNode;
  onCerrar: () => void;
  bloquear?: boolean;
  ancho?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-titulo`}
      onClose={onCerrar}
      onCancel={(e) => {
        if (bloquear) e.preventDefault();
      }}
      className={`m-auto w-[calc(100%-2rem)] ${ancho} rounded-nv border border-borde bg-elevada p-0 text-left text-tinta shadow-nv backdrop:bg-black/60`}
    >
      <div className="grid max-h-[85dvh] gap-4 overflow-y-auto p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <h2 id={`${id}-titulo`} className="flex flex-1 items-center gap-2 text-lg font-semibold">
            {icono}
            {titulo}
          </h2>
          {!bloquear && (
            <button
              type="button"
              onClick={() => ref.current?.close()}
              aria-label="Cerrar ventana"
              title="Cerrar"
              className="-mt-1 -mr-1 grid size-9 shrink-0 place-items-center rounded-lg text-tinta-tenue hover:bg-white/[0.06] hover:text-tinta"
            >
              <X className="size-5" aria-hidden="true" />
            </button>
          )}
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** Enlace con aspecto de botón pequeño (WhatsApp, Telegram, correo). */
export const claseEnlaceBoton =
  'inline-flex items-center gap-1.5 rounded-[0.875rem] border border-borde-fuerte px-3 py-1.5 text-sm font-semibold hover:border-cian';

export function Opcion({
  nombre,
  valor,
  actual,
  onElegir,
  children,
}: {
  nombre: string;
  valor: string;
  actual: string;
  onElegir: (v: string) => void;
  children: ReactNode;
}) {
  return (
    <label
      className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm ${
        actual === valor ? 'border-cian bg-cian/10' : 'border-borde'
      }`}
    >
      <input
        type="radio"
        name={nombre}
        value={valor}
        checked={actual === valor}
        onChange={() => onElegir(valor)}
        className="accent-[var(--color-cian)]"
      />
      {children}
    </label>
  );
}

export function CopiarIcono({ valor, que }: { valor: string; que: string }) {
  const [listo, setListo] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(valor)
          .then(() => {
            setListo(true);
            setTimeout(() => setListo(false), 1500);
          })
          .catch(() => undefined);
      }}
      aria-label={`Copiar ${que}`}
      title={`Copiar ${que}`}
      className="rounded-md p-1 text-tinta-tenue hover:text-tinta"
    >
      {listo ? <Check className="size-3.5 text-exito" /> : <Copy className="size-3.5" />}
    </button>
  );
}
