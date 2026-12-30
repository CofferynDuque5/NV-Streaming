'use client';

import {
  esTitular,
  generarClave,
  generarPin,
  largoPin,
  type PerfilCuentaPublico,
  TEXTOS_PLATAFORMA,
  type TipoPlataforma,
} from '@nv/shared';
import { Scissors, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { useRouter } from 'next/navigation';
import { type ErrorLlamada, erroresPorCampo, llamarApi } from '@/lib/api-cliente';
import { claveDia } from '@/lib/formato';
import { Dialogo, Opcion } from './piezas';
import { pedirAvisoCuenta } from './avisar-datos';

/**
 * Corte por incumplimiento (o liberar al terminar): el perfil queda libre y,
 * si se pide, la cuenta guarda una clave nueva y el perfil un PIN nuevo. Con
 * clave nueva se ofrece avisar a los que siguen en la cuenta.
 */
export function CortarPerfil({
  cuentaId,
  perfil,
  tipo,
  otrosActivos,
  servicio,
}: {
  cuentaId: string;
  /** Nombre del servicio (Prime Video usa PIN de 5 cifras). */
  servicio?: string | undefined;
  perfil: PerfilCuentaPublico;
  tipo: TipoPlataforma;
  /** Clientes vigentes que seguirían en la cuenta. */
  otrosActivos: number;
}) {
  const [abierto, setAbierto] = useState(false);
  const [modoClave, setModoClave] = useState('misma');
  const [clave, setClave] = useState('');
  const [modoPin, setModoPin] = useState('mismo');
  const [pin, setPin] = useState('');
  const [avisar, setAvisar] = useState(true);
  const [motivo, setMotivo] = useState('');
  const [listo, setListo] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<ErrorLlamada | null>(null);
  const router = useRouter();
  const campos = erroresPorCampo(error);
  const textos = TEXTOS_PLATAFORMA[tipo];
  const terminada = perfil.asignacion?.terminada ?? false;
  // Cortar a quien aún no vence pide el motivo: el cliente lo ve como «Suspendida por…».
  const a = perfil.asignacion;
  const vigente =
    !!a &&
    (a.estado === 'activa' || a.estado === 'en_gracia') &&
    (!a.venceEn || claveDia(a.venceEn) > claveDia(new Date().toISOString()));
  // Miembro de un plan familiar con su correo: el cupo lo conserva y la clave nueva es la suya.
  const miembro = tipo === 'familiar' && !esTitular(tipo, perfil.numero) && perfil.tieneMiembro;

  function cerrar() {
    if (listo) router.refresh();
    setAbierto(false);
    setListo(false);
    setModoClave('misma');
    setModoPin('mismo');
    setClave('');
    setPin('');
    setMotivo('');
  }

  async function confirmar() {
    const claveNueva = modoClave === 'nueva' ? clave.trim() : '';
    setCargando(true);
    setError(null);
    const r = await llamarApi('POST', `/cuentas/${cuentaId}/perfiles/${perfil.id}/liberar`, {
      ...(motivo.trim() ? { motivo: motivo.trim() } : {}),
      ...(claveNueva ? { nuevaClave: claveNueva } : {}),
      ...(modoPin === 'nuevo' && pin.trim() ? { nuevoPin: pin.trim() } : {}),
    });
    setCargando(false);
    if (!r.ok) return setError(r.error);
    // El aviso se pide antes de refrescar: al refrescar, este perfil queda libre y su botón se va.
    if (claveNueva && !miembro && avisar && otrosActivos > 0) {
      cerrar();
      pedirAvisoCuenta(cuentaId);
      router.refresh();
    } else {
      // Se refresca al cerrar los pasos: al refrescar, este perfil queda libre y el botón se va.
      setListo(true);
    }
  }

  return (
    <>
      <Boton
        tamano="sm"
        variante={terminada ? 'secundario' : 'fantasma'}
        icono={<Scissors className="size-3.5" />}
        onClick={() => setAbierto(true)}
        aria-label={`Cortar ${perfil.nombre}`}
      >
        {terminada ? 'Liberar' : 'Cortar'}
      </Boton>
      {abierto && (
        <Dialogo
          titulo={listo ? `${textos.lugar} liberado` : 'Cortar y liberar'}
          icono={<Scissors className="size-5 text-marca" aria-hidden="true" />}
          onCerrar={cerrar}
          bloquear={cargando}
        >
          {listo ? (
            <>
              <Alerta tono="exito">
                {perfil.nombre} quedó libre
                {miembro ? ' y conserva el correo del miembro' : ''}
                {modoClave === 'nueva'
                  ? miembro
                    ? ', con la clave nueva del miembro guardada'
                    : ' y la cuenta tiene la clave nueva guardada'
                  : ''}
                {modoPin === 'nuevo' ? ', con PIN nuevo' : ''}.
              </Alerta>
              <ol className="grid list-decimal gap-1 pl-5 text-sm text-tinta-suave">
                <li>
                  Entra a la cuenta en {textos.lugar === 'Perfil' ? 'la plataforma' : 'el plan'}.
                </li>
                {modoClave === 'nueva' && <li>Cambia la clave por la nueva que guardaste.</li>}
                {tipo === 'familiar' ? (
                  <li>Saca al miembro de ese cupo del plan familiar.</li>
                ) : (
                  <li>
                    Ubica el {textos.lugar.toLowerCase()} y déjalo listo
                    {modoPin === 'nuevo' ? ' con el PIN nuevo' : ''}.
                  </li>
                )}
              </ol>
              <div className="flex justify-end">
                <Boton variante="fantasma" onClick={cerrar}>
                  Cerrar
                </Boton>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-tinta-suave">
                {perfil.asignacion?.cliente.nombre ?? 'El cliente'} deja de tener {perfil.nombre}.
                {vigente
                  ? ' Todavía no vence: su suscripción queda suspendida y verá el motivo.'
                  : ' Su suscripción no cambia: si no pagó, márcala aparte.'}{' '}
                Hay {otrosActivos === 1 ? '1 persona más' : `${otrosActivos} personas más`} usando
                la cuenta.
              </p>
              {(vigente || campos.motivo) && (
                <label className="grid gap-1.5 text-sm">
                  <span className="font-medium">Motivo del corte</span>
                  <textarea
                    value={motivo}
                    onChange={(e) => setMotivo(e.currentTarget.value)}
                    rows={2}
                    maxLength={300}
                    required
                    placeholder="Ej.: Compartió la cuenta con otras personas."
                    aria-invalid={campos.motivo ? true : undefined}
                    className="min-w-0 rounded-xl border border-borde bg-hundida px-3 py-2 text-sm"
                  />
                  <span className="text-xs text-tinta-tenue">
                    El cliente verá «Suspendida por: …» y su servicio deja de estar vigente.
                  </span>
                  {campos.motivo && <span className="text-xs text-peligro">{campos.motivo}</span>}
                </label>
              )}
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm font-medium">
                  {miembro ? 'Contraseña del miembro' : 'Contraseña de la cuenta'}
                </legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Opcion nombre="clave" valor="misma" actual={modoClave} onElegir={setModoClave}>
                    Misma contraseña
                  </Opcion>
                  <Opcion
                    nombre="clave"
                    valor="nueva"
                    actual={modoClave}
                    onElegir={(v) => {
                      setModoClave(v);
                      if (!clave) setClave(generarClave());
                    }}
                  >
                    Nueva contraseña
                  </Opcion>
                </div>
                {modoClave === 'nueva' && (
                  <div className="flex gap-2">
                    <input
                      aria-label="Contraseña nueva"
                      value={clave}
                      onChange={(e) => setClave(e.currentTarget.value)}
                      spellCheck={false}
                      autoComplete="off"
                      className="h-10 min-w-0 flex-1 rounded-xl border border-borde bg-hundida px-3 font-mono text-sm"
                    />
                    <Boton
                      tamano="sm"
                      variante="secundario"
                      icono={<Wand2 className="size-3.5" />}
                      onClick={() => setClave(generarClave())}
                    >
                      Generar
                    </Boton>
                  </div>
                )}
                {campos.nuevaClave && <p className="text-xs text-peligro">{campos.nuevaClave}</p>}
                <p className="text-xs text-tinta-tenue">
                  {miembro
                    ? 'El cupo conserva el correo del miembro (para borrarlo usa «Eliminar»). La cuenta principal no cambia.'
                    : 'Cambiarla evita que el cliente cortado siga entrando. Cámbiala también en la plataforma. A los que siguen les avisamos solos (sin la clave).'}
                </p>
              </fieldset>
              {textos.usaPin && (
                <fieldset className="grid gap-2">
                  <legend className="mb-1 text-sm font-medium">PIN del perfil</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Opcion nombre="pin" valor="mismo" actual={modoPin} onElegir={setModoPin}>
                      Mismo PIN
                    </Opcion>
                    <Opcion
                      nombre="pin"
                      valor="nuevo"
                      actual={modoPin}
                      onElegir={(v) => {
                        setModoPin(v);
                        if (!pin) setPin(generarPin(largoPin(servicio)));
                      }}
                    >
                      Nuevo PIN
                    </Opcion>
                  </div>
                  {modoPin === 'nuevo' && (
                    <div className="flex gap-2">
                      <input
                        aria-label="PIN nuevo"
                        value={pin}
                        inputMode="numeric"
                        maxLength={8}
                        onChange={(e) => setPin(e.currentTarget.value)}
                        className="h-10 w-32 rounded-xl border border-borde bg-hundida px-3 font-mono text-sm"
                      />
                      <Boton
                        tamano="sm"
                        variante="secundario"
                        icono={<Wand2 className="size-3.5" />}
                        onClick={() => setPin(generarPin(largoPin(servicio)))}
                      >
                        Generar
                      </Boton>
                    </div>
                  )}
                  {campos.nuevoPin && <p className="text-xs text-peligro">{campos.nuevoPin}</p>}
                </fieldset>
              )}
              {modoClave === 'nueva' && !miembro && otrosActivos > 0 && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={avisar}
                    onChange={(e) => setAvisar(e.currentTarget.checked)}
                  />
                  Armar también el mensaje con la clave nueva para{' '}
                  {otrosActivos === 1 ? 'la persona que sigue' : `los ${otrosActivos} que siguen`}
                </label>
              )}
              {error && !error.campos && <Alerta tono="peligro">{error.mensaje}</Alerta>}
              <div className="flex flex-wrap justify-end gap-2">
                <Boton variante="fantasma" onClick={cerrar} disabled={cargando}>
                  Cancelar
                </Boton>
                <Boton
                  cargando={cargando}
                  disabled={vigente && motivo.trim().length < 3}
                  onClick={() => void confirmar()}
                >
                  Confirmar corte
                </Boton>
              </div>
            </>
          )}
        </Dialogo>
      )}
    </>
  );
}
