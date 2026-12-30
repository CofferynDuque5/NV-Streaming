'use client';

import type { AvisoCuenta, AvisosCuenta } from '@nv/shared';
import { BellRing, Check, Mail, MessageCircle, Send } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { BotonCopiar } from '@/componentes/accesos';
import { Alerta } from '@/componentes/ui/alerta';
import { Boton } from '@/componentes/ui/boton';
import { Insignia } from '@/componentes/ui/insignia';
import { llamarApi } from '@/lib/api-cliente';
import { Dialogo, claseEnlaceBoton, Opcion } from './piezas';

/** Pide abrir «Avisar datos» de una cuenta (después de cambiar la clave o de un corte). */
const EVENTO_AVISAR = 'nv:avisar-cuenta';
export function pedirAvisoCuenta(cuentaId: string) {
  window.dispatchEvent(new CustomEvent<string>(EVENTO_AVISAR, { detail: cuentaId }));
}

function Fila({
  aviso,
  incluido,
  enviado,
  onIncluir,
  onEnviado,
}: {
  aviso: AvisoCuenta;
  incluido: boolean;
  enviado: boolean;
  onIncluir: (v: boolean) => void;
  onEnviado: () => void;
}) {
  const [verTexto, setVerTexto] = useState(false);
  return (
    <li className="grid gap-2 rounded-xl border border-borde p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={incluido}
            onChange={(e) => onIncluir(e.currentTarget.checked)}
          />
          <span className="font-medium">{aviso.cliente.nombre}</span>
          <span className="text-xs text-tinta-tenue">{aviso.perfil}</span>
        </label>
        <Insignia tono={enviado ? 'exito' : 'neutro'}>{enviado ? 'Enviado' : 'Pendiente'}</Insignia>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {aviso.whatsapp && (
          <a
            href={aviso.whatsapp}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onEnviado}
            className={claseEnlaceBoton}
          >
            <MessageCircle className="size-4" aria-hidden="true" />
            WhatsApp
          </a>
        )}
        {aviso.telegram && (
          <a
            href={`https://t.me/${aviso.telegram}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              void navigator.clipboard?.writeText(aviso.texto).catch(() => undefined);
              onEnviado();
            }}
            className={claseEnlaceBoton}
            title="Copia el mensaje y abre el chat: pégalo allí."
          >
            <Send className="size-4" aria-hidden="true" />
            Telegram
          </a>
        )}
        {aviso.correo && (
          <a href={aviso.correo} onClick={onEnviado} className={claseEnlaceBoton}>
            <Mail className="size-4" aria-hidden="true" />
            Correo
          </a>
        )}
        {!aviso.whatsapp && !aviso.telegram && !aviso.correo && (
          <span className="text-xs text-tinta-tenue">Sin contacto: copia el mensaje.</span>
        )}
        <Boton tamano="sm" variante="fantasma" onClick={() => setVerTexto((v) => !v)}>
          {verTexto ? 'Ocultar mensaje' : 'Ver mensaje'}
        </Boton>
        {!enviado && (
          <Boton
            tamano="sm"
            variante="fantasma"
            icono={<Check className="size-3.5" />}
            onClick={onEnviado}
          >
            Marcar enviado
          </Boton>
        )}
      </div>
      {verTexto && (
        <textarea
          readOnly
          value={aviso.texto}
          rows={8}
          aria-label={`Mensaje para ${aviso.cliente.nombre}`}
          className="w-full resize-y rounded-xl border border-borde bg-superficie p-3 font-mono text-xs"
        />
      )}
    </li>
  );
}

/**
 * «Avisar datos de la cuenta»: un mensaje por cliente con los datos de ahora,
 * para enviarlos a mano uno por uno. Se abre con su botón o sola después de
 * cambiar la clave (Editar cuenta) o de un corte con clave nueva.
 */
export function AvisarDatos({ cuentaId, asignados }: { cuentaId: string; asignados: number }) {
  const [abierto, setAbierto] = useState(false);
  const [incluir, setIncluir] = useState<'activos' | 'todos'>('activos');
  const [nota, setNota] = useState('');
  const [datos, setDatos] = useState<AvisosCuenta | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fuera, setFuera] = useState<Set<string>>(new Set());
  const [enviados, setEnviados] = useState<Set<string>>(new Set());
  const [despues, setDespues] = useState(false);

  const abrir = useCallback((trasCambio: boolean) => {
    setAbierto(true);
    setDespues(trasCambio);
    setDatos(null);
    setError(null);
    setFuera(new Set());
    setEnviados(new Set());
  }, []);

  useEffect(() => {
    const oir = (e: Event) => {
      if ((e as CustomEvent<string>).detail === cuentaId) abrir(true);
    };
    window.addEventListener(EVENTO_AVISAR, oir);
    return () => window.removeEventListener(EVENTO_AVISAR, oir);
  }, [cuentaId, abrir]);

  async function armar() {
    setCargando(true);
    setError(null);
    const r = await llamarApi<AvisosCuenta>('POST', `/cuentas/${cuentaId}/avisos`, {
      incluir,
      ...(nota.trim() ? { nota: nota.trim() } : {}),
    });
    setCargando(false);
    if (!r.ok) return setError(r.error.mensaje);
    setDatos(r.datos);
    setEnviados(new Set());
  }

  const lista = datos?.avisos.filter((a) => !fuera.has(a.perfilId)) ?? [];
  const avisados = lista.filter((a) => enviados.has(a.perfilId)).length;
  const siguiente = lista.find((a) => !enviados.has(a.perfilId) && a.whatsapp);
  const marcar = (id: string) => setEnviados((s) => new Set(s).add(id));

  return (
    <>
      <Boton
        variante="secundario"
        icono={<BellRing className="size-4" />}
        onClick={() => abrir(false)}
        disabled={asignados === 0}
        title={asignados === 0 ? 'Nadie usa esta cuenta todavía.' : undefined}
      >
        Avisar datos
      </Boton>
      {abierto && (
        <Dialogo
          titulo={despues ? 'Avisar datos nuevos' : 'Avisar datos de la cuenta'}
          icono={<BellRing className="size-5 text-marca" aria-hidden="true" />}
          onCerrar={() => setAbierto(false)}
          bloquear={cargando}
          ancho="max-w-2xl"
        >
          {despues && (
            <Alerta tono="info">
              Cambiaste la contraseña de esta cuenta. Elige a quién avisar y por dónde.
            </Alerta>
          )}
          {!datos ? (
            <>
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm font-medium">A quién</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Opcion
                    nombre="incluir"
                    valor="activos"
                    actual={incluir}
                    onElegir={() => setIncluir('activos')}
                  >
                    Solo activos
                  </Opcion>
                  <Opcion
                    nombre="incluir"
                    valor="todos"
                    actual={incluir}
                    onElegir={() => setIncluir('todos')}
                  >
                    Todos (incluye vencidos)
                  </Opcion>
                </div>
              </fieldset>
              <label className="grid gap-1 text-sm">
                <span className="font-medium">Nota extra para todos (opcional)</span>
                <textarea
                  value={nota}
                  onChange={(e) => setNota(e.currentTarget.value)}
                  maxLength={300}
                  rows={2}
                  placeholder="Ej.: si ve un aviso de dispositivo nuevo, acéptelo."
                  className="w-full rounded-xl border border-borde bg-hundida p-3 text-sm"
                />
              </label>
              <p className="text-xs text-tinta-tenue">
                Arma un mensaje por cliente con el correo, la clave y su perfil o cupo. Nada se
                envía solo. Queda registrado como ver credenciales.
              </p>
              {error && <Alerta tono="peligro">{error}</Alerta>}
              <div className="flex flex-wrap justify-end gap-2">
                <Boton variante="fantasma" onClick={() => setAbierto(false)} disabled={cargando}>
                  Cancelar
                </Boton>
                <Boton cargando={cargando} onClick={() => void armar()}>
                  Armar mensajes
                </Boton>
              </div>
            </>
          ) : lista.length === 0 && datos.avisos.length === 0 ? (
            <>
              <Alerta tono="info">No hay clientes que avisar en esta cuenta.</Alerta>
              <div className="flex justify-end">
                <Boton variante="fantasma" onClick={() => setAbierto(false)}>
                  Cerrar
                </Boton>
              </div>
            </>
          ) : (
            <>
              <div className="grid gap-1">
                <div className="flex items-center justify-between text-sm">
                  <span>
                    {avisados} de {lista.length} avisados
                  </span>
                  <BotonCopiar
                    texto={lista.map((a) => `— ${a.cliente.nombre}\n${a.texto}`).join('\n\n')}
                    que="todos los mensajes"
                  />
                </div>
                <div
                  className="h-2 overflow-hidden rounded-full bg-hundida"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={lista.length}
                  aria-valuenow={avisados}
                  aria-label="Avisados"
                >
                  <div
                    className="h-full bg-cian transition-[width]"
                    style={{ width: `${lista.length ? (avisados / lista.length) * 100 : 0}%` }}
                  />
                </div>
              </div>
              <ul className="grid gap-2">
                {datos.avisos.map((a) => (
                  <Fila
                    key={a.perfilId}
                    aviso={a}
                    incluido={!fuera.has(a.perfilId)}
                    enviado={enviados.has(a.perfilId)}
                    onIncluir={(v) =>
                      setFuera((s) => {
                        const n = new Set(s);
                        if (v) n.delete(a.perfilId);
                        else n.add(a.perfilId);
                        return n;
                      })
                    }
                    onEnviado={() => marcar(a.perfilId)}
                  />
                ))}
              </ul>
              <p className="text-xs text-tinta-tenue">
                WhatsApp se abre con el mensaje escrito: revísalo y envíalo tú. En Telegram el
                mensaje se copia y se abre el chat para pegarlo.
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Boton variante="fantasma" onClick={() => setAbierto(false)}>
                  Cerrar
                </Boton>
                {siguiente && (
                  <a
                    href={siguiente.whatsapp ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => marcar(siguiente.perfilId)}
                    className="inline-flex items-center gap-1.5 rounded-[0.875rem] bg-marca px-4 py-2 text-sm font-semibold text-white"
                  >
                    <MessageCircle className="size-4" aria-hidden="true" />
                    Enviar uno por uno (
                    {lista.filter((a) => !enviados.has(a.perfilId) && a.whatsapp).length})
                  </a>
                )}
              </div>
            </>
          )}
        </Dialogo>
      )}
    </>
  );
}
