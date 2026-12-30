'use client';

import { Check, UserPlus } from 'lucide-react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { Dialogo } from './piezas';
import { type PropsAlta, useAltaPerfil } from './use-alta-perfil';
import { PasoLugar, PasoCliente, PasoPlazo } from './alta-pasos';

const PASOS_ALTA = ['Lugar', 'Cliente', 'Plazo y precio'] as const;

/**
 * Agregar un cliente a un lugar libre en 3 pasos, como en el Gestor: el lugar
 * (y el correo del miembro si se une a un plan familiar), el cliente (uno que
 * ya está o uno nuevo con su canal) y el plazo con el precio. Con «Pagó con»
 * la venta entra en Caja; al terminar se abre el mensaje con los datos.
 */
export function AltaPerfil(props: PropsAlta) {
  const { perfil } = props;
  const alta = useAltaPerfil(props);
  const {
    abierto,
    paso,
    setPaso,
    planId,
    fecha,
    cargando,
    error,
    campos,
    exacta,
    abrir,
    cerrar,
    guardar,
    aviso,
  } = alta;

  return (
    <>
      <Boton
        tamano="sm"
        icono={<UserPlus className="size-3.5" />}
        onClick={() => void abrir()}
        aria-label={`Agregar cliente a ${perfil.nombre}`}
      >
        Agregar cliente
      </Boton>
      {abierto && (
        <Dialogo
          titulo={`Agregar cliente a ${perfil.nombre}`}
          icono={<UserPlus className="size-5 text-marca" aria-hidden="true" />}
          onCerrar={cerrar}
          bloquear={cargando}
        >
          <ol className="flex flex-wrap gap-2 text-xs" aria-label="Pasos">
            {PASOS_ALTA.map((t, i) => (
              <li
                key={t}
                aria-current={i === paso ? 'step' : undefined}
                className={`rounded-full border px-2.5 py-1 ${
                  i === paso
                    ? 'border-cian bg-cian/10 font-semibold'
                    : i < paso
                      ? 'border-borde text-tinta-suave'
                      : 'border-borde text-tinta-tenue'
                }`}
              >
                {i + 1}. {t}
              </li>
            ))}
          </ol>

          {paso === 0 && <PasoLugar alta={alta} />}

          {paso === 1 && <PasoCliente alta={alta} />}

          {paso === 2 && <PasoPlazo alta={alta} />}

          {error && !error.campos && <Alerta tono="peligro">{error.mensaje}</Alerta>}
          {error?.campos && paso === 2 && Object.keys(campos).length > 0 && (
            <Alerta tono="peligro">{error.mensaje}</Alerta>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {paso > 0 && (
              <Boton variante="fantasma" onClick={() => setPaso(paso - 1)} disabled={cargando}>
                Atrás
              </Boton>
            )}
            <Boton variante="fantasma" onClick={cerrar} disabled={cargando}>
              Cancelar
            </Boton>
            {paso < 2 ? (
              <Boton
                onClick={() => {
                  if (!aviso) setPaso(paso + 1);
                }}
                disabled={Boolean(aviso)}
                title={aviso ?? undefined}
              >
                Siguiente
              </Boton>
            ) : (
              <Boton
                cargando={cargando}
                disabled={!planId || (exacta && !fecha)}
                icono={<Check className="size-4" />}
                onClick={() => void guardar()}
              >
                Dar de alta
              </Boton>
            )}
          </div>
          {aviso && paso < 2 && <p className="text-right text-xs text-tinta-tenue">{aviso}</p>}
        </Dialogo>
      )}
    </>
  );
}
