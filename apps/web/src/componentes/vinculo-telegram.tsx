'use client';

import type { EnlaceVinculoTelegram, EstadoVinculoTelegram } from '@nv/shared';
import { ExternalLink } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { BotonCopiar } from '@/componentes/accesos';
import { ErrorGeneral, useAccion } from '@/componentes/admin/piezas';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton, clasesBoton } from '@/componentes/ui/boton';
import { formatearFecha, formatearFechaHora } from '@/lib/formato';

/**
 * El Telegram de una persona. `ruta` dice de quién: el propio (cliente o
 * revendedor) o, visto por el equipo, el de un cliente. El equipo solo puede
 * crear el enlace y pasárselo: vincularlo es el permiso y lo da su dueño.
 */
export function VinculoTelegram({
  estado,
  ruta,
  equipo = false,
  puedeCambiar = true,
}: {
  estado: EstadoVinculoTelegram;
  ruta: string;
  equipo?: boolean;
  puedeCambiar?: boolean;
}) {
  const router = useRouter();
  const [enlace, setEnlace] = useState<EnlaceVinculoTelegram | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const { cargando, error, ejecutar } = useAccion();
  const { vinculo } = estado;

  // Al volver de Telegram se comprueba si ya quedó vinculado.
  const esperando = Boolean(enlace) && !vinculo;
  useEffect(() => {
    if (!esperando) return;
    const revisar = () => router.refresh();
    window.addEventListener('focus', revisar);
    return () => window.removeEventListener('focus', revisar);
  }, [esperando, router]);

  async function crear() {
    const r = await ejecutar<EnlaceVinculoTelegram>('POST', `${ruta}/enlace`);
    if (r) setEnlace(r.datos);
  }

  async function quitar() {
    if (await ejecutar('DELETE', ruta)) {
      setConfirmando(false);
      setEnlace(null);
    }
  }

  if (vinculo) {
    return (
      <div className="grid grid-cols-1 gap-3 text-sm">
        <p>
          Vinculado{vinculo.usuario ? ` como @${vinculo.usuario}` : ''} desde el{' '}
          {formatearFecha(vinculo.desde)}.
        </p>
        {vinculo.bloqueado ? (
          <Alerta tono="aviso">
            {equipo
              ? 'Bloqueó el bot, así que no le llega nada. Se arregla cuando le vuelva a escribir.'
              : 'Bloqueaste el bot, así que no te llega nada. Desbloquéalo y escríbele de nuevo.'}
          </Alerta>
        ) : (
          !estado.avisosActivos && (
            <p className="text-tinta-tenue">Los avisos por Telegram están apagados por ahora.</p>
          )
        )}
        {puedeCambiar &&
          (confirmando ? (
            <div className="flex flex-wrap items-center gap-2">
              <span>¿Dejar de enviar avisos por Telegram?</span>
              <Boton
                variante="peligro"
                tamano="sm"
                cargando={cargando}
                onClick={() => void quitar()}
              >
                Sí, desvincular
              </Boton>
              <Boton variante="fantasma" tamano="sm" onClick={() => setConfirmando(false)}>
                No
              </Boton>
            </div>
          ) : (
            <div>
              <Boton variante="secundario" tamano="sm" onClick={() => setConfirmando(true)}>
                Desvincular
              </Boton>
            </div>
          ))}
        <ErrorGeneral error={error} />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-3 text-sm">
      {equipo && <p className="text-tinta-suave">Todavía no vinculó su Telegram.</p>}
      {enlace ? (
        <>
          <p>
            {equipo
              ? 'Envíale este enlace. Al abrirlo y tocar «Iniciar» queda vinculado.'
              : 'Abre Telegram y toca «Iniciar». Al volver aquí verás tu cuenta vinculada.'}
          </p>
          {equipo ? (
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-lg border border-borde bg-hundida px-3 py-2 font-mono text-xs">
                {enlace.url}
              </code>
              <BotonCopiar texto={enlace.url} que="el enlace de Telegram" />
            </div>
          ) : (
            <div>
              <a
                href={enlace.url}
                target="_blank"
                rel="noreferrer"
                className={clasesBoton('primario', 'sm')}
              >
                <ExternalLink className="size-4" aria-hidden="true" /> Abrir Telegram
              </a>
            </div>
          )}
          <p className="text-xs text-tinta-tenue">
            Sirve una sola vez y caduca el {formatearFechaHora(enlace.caducaEn)}.
          </p>
        </>
      ) : (
        puedeCambiar && (
          <div>
            <Boton
              variante="secundario"
              tamano="sm"
              cargando={cargando}
              onClick={() => void crear()}
            >
              {equipo ? 'Crear enlace para vincular' : 'Vincular mi Telegram'}
            </Boton>
          </div>
        )
      )}
      <ErrorGeneral error={error} />
    </div>
  );
}
