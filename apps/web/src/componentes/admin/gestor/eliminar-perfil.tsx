'use client';

import {
  esTitular,
  type PerfilCuentaPublico,
  TEXTOS_PLATAFORMA,
  type TipoPlataforma,
} from '@nv/shared';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { useRouter } from 'next/navigation';
import { type ErrorLlamada, llamarApi } from '@/lib/api-cliente';
import { Dialogo } from './piezas';

/**
 * «Eliminar» del Gestor: el lugar queda libre, en un plan familiar se borra el
 * correo y la clave del miembro, y la suscripción se cancela. El cliente y su
 * historial se conservan. Se confirma escribiendo ELIMINAR.
 */
export function EliminarPerfil({
  perfil,
  tipo,
}: {
  perfil: PerfilCuentaPublico;
  tipo: TipoPlataforma;
}) {
  const [abierto, setAbierto] = useState(false);
  const [confirmacion, setConfirmacion] = useState('');
  const [listo, setListo] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<ErrorLlamada | null>(null);
  const router = useRouter();
  const textos = TEXTOS_PLATAFORMA[tipo];
  const miembro = tipo === 'familiar' && !esTitular(tipo, perfil.numero) && perfil.tieneMiembro;
  const a = perfil.asignacion;
  if (!a) return null;
  const confirmado = confirmacion.trim().toUpperCase() === 'ELIMINAR';

  function cerrar() {
    if (listo) router.refresh();
    setAbierto(false);
    setListo(false);
    setConfirmacion('');
    setError(null);
  }

  async function confirmar() {
    if (!confirmado || !a) return;
    setCargando(true);
    setError(null);
    const r = await llamarApi('POST', `/suscripciones/${a.suscripcionId}/eliminar-del-lugar`, {});
    setCargando(false);
    if (!r.ok) return setError(r.error);
    setListo(true);
  }

  return (
    <>
      <Boton
        tamano="sm"
        variante="fantasma"
        icono={<Trash2 className="size-3.5" />}
        onClick={() => setAbierto(true)}
        aria-label={`Eliminar a ${a.cliente.nombre} de ${perfil.nombre}`}
      >
        Eliminar
      </Boton>
      {abierto && (
        <Dialogo
          titulo={listo ? 'Cliente eliminado' : 'Eliminar cliente'}
          icono={<Trash2 className="size-5 text-peligro" aria-hidden="true" />}
          onCerrar={cerrar}
          bloquear={cargando}
        >
          {listo ? (
            <>
              <Alerta tono="exito">
                {a.cliente.nombre} salió de {perfil.nombre}
                {miembro ? ' y se borró el correo del miembro' : ''}. Su suscripción quedó
                cancelada; el cliente y su historial se conservan.
              </Alerta>
              <div className="flex justify-end">
                <Boton variante="fantasma" onClick={cerrar}>
                  Cerrar
                </Boton>
              </div>
            </>
          ) : (
            <>
              <Alerta tono="aviso">
                {miembro
                  ? 'A diferencia de «Cortar», se borra el correo y la clave del miembro de este cupo y su suscripción se cancela. No se puede deshacer.'
                  : `${perfil.nombre} queda libre y la suscripción de ${a.cliente.nombre} se cancela (se anulan sus facturas abiertas). No se puede deshacer.`}
              </Alerta>
              <label className="grid gap-1 text-sm">
                <span>
                  Escribe <b>ELIMINAR</b> para confirmar
                </span>
                <input
                  value={confirmacion}
                  onChange={(e) => setConfirmacion(e.currentTarget.value)}
                  autoComplete="off"
                  className="h-10 rounded-xl border border-borde bg-hundida px-3 text-sm"
                />
              </label>
              {error && <Alerta tono="peligro">{error.mensaje}</Alerta>}
              <div className="flex flex-wrap justify-end gap-2">
                <Boton variante="fantasma" onClick={cerrar} disabled={cargando}>
                  Cancelar
                </Boton>
                <Boton
                  variante="peligro"
                  cargando={cargando}
                  disabled={!confirmado}
                  onClick={() => void confirmar()}
                >
                  Eliminar {textos.lugar === 'Perfil' ? 'del perfil' : 'del cupo'}
                </Boton>
              </div>
            </>
          )}
        </Dialogo>
      )}
    </>
  );
}
