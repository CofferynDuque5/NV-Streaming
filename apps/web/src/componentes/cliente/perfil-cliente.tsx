'use client';

import {
  type AccionProveedor,
  type CodigoDelCliente,
  type EstadoCambioClave,
  type PerfilDelCliente,
  type PerfilRevelado,
  type ResultadoProveedor,
  ZONA_HORARIA,
} from '@nv/shared';
import clsx from 'clsx';
import { ChevronDown, ExternalLink, EyeOff, KeyRound, MailSearch } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Boton } from '@/componentes/ui/boton';
import { Campo } from '@/componentes/ui/campo';
import { type ErrorLlamada, llamarApi } from '@/lib/api-cliente';
import { BotonCopiar, MensajeError, PildoraEstado } from './pago';
import { claseEnlace, MiniaturaServicio } from './piezas-cuenta';

/** Segundos que los datos quedan a la vista antes de ocultarse solos. */
const SEGUNDOS_VISIBLES = 120;

/** Condiciones que ve el cliente al abrir sus datos de acceso. */
const CONDICIONES_SERVICIO = [
  'El servicio es válido únicamente para 1 dispositivo.',
  'Las descargas deben realizarse solo en un mismo dispositivo.',
  'No modificar perfiles, nombres ni configuraciones.',
  'No abrir la cuenta en más de un dispositivo.',
  'No compartir credenciales con terceros.',
  'El cliente debe reportar fallas de inmediato. Si no se informa a tiempo, no se repondrán días perdidos.',
  'No se realizan reembolsos ni cambios de suscripción, excepto en casos de falla técnica sin solución.',
  'El incumplimiento de las condiciones resultará en la suspensión inmediata del servicio sin derecho a reclamo.',
] as const;

/** Una fila de datos: etiqueta arriba, valor abajo y el botón de copiar a la derecha. */
function Dato({ etiqueta, valor, copiar }: { etiqueta: string; valor: string; copiar?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-borde py-2.5 last:border-b-0">
      <div className="grid min-w-0 gap-0.5">
        <small className="text-xs text-tinta-tenue">{etiqueta}</small>
        <span className="text-[0.95rem] font-medium break-all select-all">{valor}</span>
      </div>
      {copiar && <BotonCopiar texto={valor} etiqueta={copiar} soloIcono />}
    </div>
  );
}

const TEXTO_ENLACE = {
  hogar: 'Sí, fui yo: actualizar el Hogar',
  verificar: 'Abrir el enlace de verificación',
  acceso: 'Abrir el enlace de acceso',
  restablecer: 'Abrir el enlace para cambiar la contraseña',
} as const;

/** Nombre corto de cada botón del proveedor, como en su panel. */
const BOTON_PROVEEDOR: Record<AccionProveedor, string> = {
  code: 'Código de inicio',
  code6: 'Código de 6 dígitos',
  link: 'Cambiar contraseña',
  sobre: 'Código de acceso',
  hogar: 'Hogar / viaje',
};

/**
 * Cuentas del proveedor (ikercuentas): el servidor entra a su panel, pulsa el mismo
 * botón y muestra el código o el enlace. Tarda unos segundos.
 */
function BotonesProveedor({
  suscripcionId,
  ruta,
  acciones,
}: {
  suscripcionId: string;
  ruta: string;
  acciones: AccionProveedor[];
}) {
  const [cargando, setCargando] = useState<AccionProveedor | null>(null);
  const [error, setError] = useState<ErrorLlamada | null>(null);
  const [resultado, setResultado] = useState<{
    accion: AccionProveedor;
    r: ResultadoProveedor;
  } | null>(null);

  async function pedir(accion: AccionProveedor) {
    setCargando(accion);
    setError(null);
    setResultado(null);
    const r = await llamarApi<ResultadoProveedor>(
      'POST',
      `${ruta}/${suscripcionId}/codigo-proveedor`,
      { accion },
    );
    setCargando(null);
    if (!r.ok) return setError(r.error);
    setResultado({ accion, r: r.datos });
  }

  const c = resultado?.r;
  return (
    <div className="grid gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        {acciones.map((a) => (
          <Boton
            key={a}
            variante="secundario"
            tamano="sm"
            cargando={cargando === a}
            disabled={cargando !== null && cargando !== a}
            icono={<MailSearch className="size-3.5" aria-hidden="true" />}
            onClick={() => void pedir(a)}
          >
            {BOTON_PROVEEDOR[a]}
          </Boton>
        ))}
      </div>
      <span className="text-xs text-tinta-tenue">
        {cargando
          ? 'Buscando en el panel del proveedor… puede tardar hasta un minuto.'
          : 'Pídelo primero en la app y luego toca el botón que corresponda.'}
      </span>
      {error && <MensajeError error={error} />}
      <div aria-live="polite">
        {c &&
          (c.codigo || c.enlace ? (
            <div className="grid gap-2">
              {c.codigo && (
                <div className="flex items-center justify-between gap-3 rounded-[0.875rem] bg-cian/[0.07] px-3.5 py-3">
                  <b className="font-mono text-[1.375rem] tracking-[0.18em] break-all select-all">
                    {c.codigo}
                  </b>
                  <BotonCopiar texto={c.codigo} etiqueta="el código" soloIcono />
                </div>
              )}
              {c.enlace && (
                <a
                  href={c.enlace.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex items-center gap-2 justify-self-start rounded-[0.875rem] border border-cian bg-cian/[0.08] px-3.5 py-2 text-sm font-semibold hover:bg-cian/[0.14]"
                >
                  <ExternalLink className="size-4" aria-hidden="true" />
                  {TEXTO_ENLACE[c.enlace.tipo]}
                </a>
              )}
              <p className="text-xs text-tinta-tenue">
                Úsalo enseguida: los códigos vencen en pocos minutos.
              </p>
            </div>
          ) : (
            <p className="text-sm text-tinta-suave">{c.mensaje}</p>
          ))}
      </div>
    </div>
  );
}

/** El último código o enlace que llegó al correo de la cuenta (Netflix, Disney+…). */
function PedirCodigo({ suscripcionId, ruta }: { suscripcionId: string; ruta: string }) {
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<ErrorLlamada | null>(null);
  const [resultado, setResultado] = useState<{ codigo: CodigoDelCliente | null } | null>(null);

  async function pedir() {
    setCargando(true);
    setError(null);
    const r = await llamarApi<{ codigo: CodigoDelCliente | null }>(
      'POST',
      `${ruta}/${suscripcionId}/codigo`,
      {},
    );
    setCargando(false);
    if (!r.ok) return setError(r.error);
    setResultado(r.datos);
  }

  const c = resultado?.codigo;
  return (
    <div className="grid gap-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <Boton
          variante="secundario"
          tamano="sm"
          cargando={cargando}
          icono={<MailSearch className="size-3.5" aria-hidden="true" />}
          onClick={() => void pedir()}
        >
          {resultado ? 'Buscar otra vez' : 'Ver mi código de acceso'}
        </Boton>
        <span className="text-xs text-tinta-tenue">
          Pídelo primero en la app («Enviar código» o «Actualizar Hogar»).
        </span>
      </div>
      {error && <MensajeError error={error} />}
      <div aria-live="polite">
        {resultado &&
          (c ? (
            <div className="grid gap-2">
              {c.codigo && (
                <div className="flex items-center justify-between gap-3 rounded-[0.875rem] bg-cian/[0.07] px-3.5 py-3">
                  <b className="font-mono text-[1.375rem] tracking-[0.18em] break-all select-all">
                    {c.codigo}
                  </b>
                  <BotonCopiar texto={c.codigo} etiqueta="el código" soloIcono />
                </div>
              )}
              {c.enlace && (
                <a
                  href={c.enlace.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex items-center gap-2 justify-self-start rounded-[0.875rem] border border-cian bg-cian/[0.08] px-3.5 py-2 text-sm font-semibold hover:bg-cian/[0.14]"
                >
                  <ExternalLink className="size-4" aria-hidden="true" />
                  {TEXTO_ENLACE[c.enlace.tipo]}
                </a>
              )}
              <p className="text-xs text-tinta-tenue">
                Llegó {new Date(c.recibidoEn).toLocaleTimeString('es-VE', { timeStyle: 'short' })}.
                Úsalo enseguida: los códigos vencen en pocos minutos.
              </p>
            </div>
          ) : (
            <p className="text-sm text-tinta-suave">
              No llegó ningún código en los últimos 30 minutos. Pídelo en la app, espera un minuto y
              vuelve a buscar.
            </p>
          ))}
      </div>
    </div>
  );
}

const EN_CURSO_CLAVE = ['en_cola', 'trabajando', 'esperando_ayuda'];

/**
 * Cuenta individual de Netflix: «Cambiar contraseña» lo hace NV ACCESS en la PC del equipo
 * (NVPN del país de la cuenta y enlace de restablecer). Se sigue el avance cada 5 s y, al
 * terminar, la clave nueva sale al abrir los datos.
 */
function CambiarClave({
  suscripcionId,
  ruta,
  alTerminar,
}: {
  suscripcionId: string;
  ruta: string;
  alTerminar: () => void;
}) {
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<ErrorLlamada | null>(null);
  const [estado, setEstado] = useState<EstadoCambioClave | null>(null);
  const [marcando, setMarcando] = useState(false);
  const [clave, setClave] = useState('');
  const [guardando, setGuardando] = useState(false);
  const url = `${ruta}/${suscripcionId}/cambiar-clave`;
  const enCurso = !!estado?.estado && EN_CURSO_CLAVE.includes(estado.estado);
  const terminar = useRef(alTerminar);
  useEffect(() => {
    terminar.current = alTerminar;
  });

  // Al abrir: si ya hay un cambio en curso, se sigue mostrando su avance.
  useEffect(() => {
    let vivo = true;
    void llamarApi<EstadoCambioClave>('GET', url).then((r) => {
      if (vivo && r.ok && r.datos.estado && EN_CURSO_CLAVE.includes(r.datos.estado))
        setEstado(r.datos);
    });
    return () => {
      vivo = false;
    };
  }, [url]);

  useEffect(() => {
    if (!enCurso) return;
    let vueltas = 0;
    const id = setInterval(() => {
      vueltas++;
      // Hasta 10 minutos; después se deja de preguntar (se puede volver a abrir).
      if (vueltas > 120) return clearInterval(id);
      void llamarApi<EstadoCambioClave>('GET', url).then((r) => {
        if (!r.ok) return;
        setEstado(r.datos);
        if (r.datos.estado === 'lista') terminar.current();
      });
    }, 5000);
    return () => clearInterval(id);
  }, [enCurso, url]);

  async function pedir() {
    setCargando(true);
    setError(null);
    const r = await llamarApi<EstadoCambioClave>('POST', url, {});
    setCargando(false);
    if (!r.ok) return setError(r.error);
    setEstado(r.datos);
  }

  // «Ya la cambié yo»: marca a mano el cambio hecho. Si se escribe la clave que quedó, se guarda.
  async function marcar() {
    const nueva = clave.trim();
    setGuardando(true);
    setError(null);
    const r = await llamarApi<EstadoCambioClave>('POST', `${url}/hecho`, {
      ...(nueva ? { clave: nueva } : {}),
    });
    setGuardando(false);
    if (!r.ok) return setError(r.error);
    setEstado(r.datos);
    setMarcando(false);
    setClave('');
    terminar.current();
  }

  let aviso: string | null = null;
  if (estado?.estado === 'en_cola')
    aviso = 'En espera: el robot la cambiará en un momento con la VPN del país de la cuenta.';
  else if (estado?.estado === 'trabajando' || estado?.estado === 'esperando_ayuda')
    aviso = 'Cambiando la contraseña… puede tardar unos minutos.';
  else if (estado?.estado === 'lista')
    aviso = 'Listo: la contraseña cambió. Arriba ya está la nueva.';
  else if (estado?.estado === 'error' || estado?.estado === 'cancelada')
    aviso = `No se pudo cambiar. ${estado.mensaje ?? ''} Puedes intentarlo otra vez.`.trim();

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2.5">
        <Boton
          variante="secundario"
          tamano="sm"
          cargando={cargando || enCurso}
          disabled={enCurso}
          icono={<KeyRound className="size-3.5" aria-hidden="true" />}
          onClick={() => void pedir()}
        >
          Cambiar contraseña
        </Boton>
        <span className="text-xs text-tinta-tenue">
          La cambiamos nosotros por una nueva y te la mostramos aquí.
        </span>
      </div>
      {!marcando ? (
        <button
          type="button"
          onClick={() => {
            setMarcando(true);
            setError(null);
          }}
          className="justify-self-start text-sm font-medium text-tinta-suave underline-offset-2 hover:text-tinta hover:underline"
        >
          Ya la cambié yo
        </button>
      ) : (
        <div className="grid gap-2.5 rounded-xl border border-borde bg-white/[0.03] p-3">
          <Campo
            etiqueta="Contraseña que quedó"
            type="password"
            autoComplete="off"
            maxLength={64}
            value={clave}
            onChange={(e) => setClave(e.target.value)}
            ayuda="Escribe la contraseña con la que quedó la cuenta. Si dejaste la misma que ya aparece arriba, puedes dejarlo vacío."
          />
          <div className="flex flex-wrap items-center gap-2.5">
            <Boton tamano="sm" cargando={guardando} onClick={() => void marcar()}>
              Marcar como cambiada
            </Boton>
            <Boton
              variante="fantasma"
              tamano="sm"
              disabled={guardando}
              onClick={() => {
                setMarcando(false);
                setClave('');
                setError(null);
              }}
            >
              Cancelar
            </Boton>
          </div>
        </div>
      )}
      {error && <MensajeError error={error} />}
      <p aria-live="polite" className="text-sm text-tinta-suave">
        {aviso}
      </p>
    </div>
  );
}

const QUE_CAMBIO: Record<string, string> = {
  correo: 'el correo',
  clave: 'la clave',
  pin: 'el PIN',
  nombre: 'el nombre del perfil',
  correo_miembro: 'el correo del miembro',
  clave_miembro: 'la clave del miembro',
};

/** «Cambió la clave y el PIN» o «Se pasó a otra cuenta (…)». */
function queCambio(cambios: string[]): string {
  if (cambios.includes('movido')) return 'Se pasó a otra cuenta (correo, clave y perfil nuevos)';
  const partes = [...new Set(cambios.map((c) => QUE_CAMBIO[c]).filter(Boolean))] as string[];
  if (!partes.length) return 'Cambiaron los datos de acceso';
  const lista =
    partes.length === 1 ? partes[0]! : `${partes.slice(0, -1).join(', ')} y ${partes.at(-1)!}`;
  return `Cambió ${lista}`;
}

const fechaCorta = new Intl.DateTimeFormat('es', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: ZONA_HORARIA,
});

/** Mensaje completo con todos los datos, listo para pegar y enviar. */
function mensajeCompleto(perfil: PerfilDelCliente, d: PerfilRevelado): string {
  const completa = perfil.modo === 'completa';
  const lineas = [
    perfil.cambioReciente
      ? `ACTUALIZACIÓN DE DATOS – ${perfil.servicio.nombre}`
      : `DATOS DE ACCESO – ${perfil.servicio.nombre}`,
    '',
  ];
  if (perfil.cambioReciente) lineas.push(`${queCambio(perfil.cambioReciente.cambios)}.`, '');
  if (perfil.cliente) lineas.push(`Cliente: ${perfil.cliente.nombre}`);
  lineas.push(`Plan: ${perfil.plan.nombre}`);
  lineas.push(`${d.miembro ? 'Correo (miembro del plan)' : 'Correo o usuario'}: ${d.usuario}`);
  if (d.clave && d.tipo !== 'correo') lineas.push(`Clave: ${d.clave}`);
  if (!completa && d.tipo === 'perfiles') lineas.push(`Perfil: ${d.perfil}`);
  if (d.pin) lineas.push(`PIN: ${d.pin}`);
  lineas.push(
    '',
    completa
      ? 'No cambies la clave ni el correo de la cuenta.'
      : 'Usa solo tu perfil y no cambies la clave, el correo ni los otros perfiles.',
  );
  return lineas.join('\n');
}

/**
 * Perfil de una cuenta compartida en «Mis accesos»: una fila plegable con el
 * logo del servicio. Al abrirla se confirma que los datos son personales; se
 * piden, quedan registrados y se ocultan solos a los dos minutos.
 */
export function TarjetaPerfilCliente({
  perfil,
  detalle,
  titulo: tituloTexto,
  ruta = '/mi/perfiles',
}: {
  perfil: PerfilDelCliente;
  /** Título de la fila; por defecto «Servicio · Plan». El revendedor ve el nombre del cliente. */
  titulo?: string;
  /** «Perfil 2 · vence el 3 de noviembre». */
  detalle: string;
  /** El revendedor ve los perfiles de sus clientes en «/revendedor/perfiles». */
  ruta?: string;
}) {
  const titulo = useId();
  const cuerpoId = useId();
  const [fase, setFase] = useState<'cerrado' | 'confirmar' | 'visto'>('cerrado');
  const [datos, setDatos] = useState<PerfilRevelado | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<ErrorLlamada | null>(null);
  const completa = perfil.modo === 'completa';
  // Con cambio automático, el botón «Cambiar contraseña» del proveedor no se muestra.
  const acciones = (perfil.accionesProveedor ?? []).filter(
    (a) => !(perfil.cambiaClave && a === 'link'),
  );
  const que = completa ? 'los datos de tu cuenta' : 'los datos de tu perfil';
  const abierto = fase !== 'cerrado';

  useEffect(() => {
    if (fase !== 'visto') return;
    const t = setTimeout(() => {
      setDatos(null);
      setFase('cerrado');
    }, SEGUNDOS_VISIBLES * 1000);
    return () => clearTimeout(t);
  }, [fase]);

  function cerrar() {
    setDatos(null);
    setError(null);
    setFase('cerrado');
  }

  async function mostrar() {
    setCargando(true);
    setError(null);
    const r = await llamarApi<PerfilRevelado>(
      'POST',
      `${ruta}/${perfil.suscripcionId}/revelar`,
      {},
    );
    setCargando(false);
    if (!r.ok) return setError(r.error);
    setDatos(r.datos);
    setFase('visto');
  }

  const miniatura = (
    <MiniaturaServicio
      slug={perfil.servicioSlug ?? ''}
      categoria={perfil.categoria ?? null}
      nombre={perfil.servicio.nombre}
      imagen={perfil.servicioImagen ?? null}
      className="size-10"
    />
  );
  const textos = (
    <div className="grid min-w-0 gap-0.5 text-left">
      <h2 id={titulo} className="truncate text-[0.98rem] leading-tight font-semibold">
        {tituloTexto ?? `${perfil.servicio.nombre} · ${perfil.plan.nombre}`}
      </h2>
      <small className="flex min-w-0 items-center gap-1.5 text-[0.8rem] text-tinta-tenue">
        {perfil.disponible && (
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-exito" />
        )}
        <span className="truncate">{detalle}</span>
      </small>
    </div>
  );

  let cuerpo = null;
  if (!perfil.disponible) {
    cuerpo = (
      <p className="text-sm text-tinta-suave">
        {perfil.estado === 'pendiente_pago'
          ? 'Los datos aparecen aquí cuando confirmemos tu pago.'
          : perfil.estado === 'activa' || perfil.estado === 'en_gracia'
            ? 'Estamos revisando esta cuenta. Te escribiremos con los datos nuevos.'
            : 'Los datos no se muestran mientras tu suscripción no esté al día.'}
      </p>
    );
  } else if (fase === 'visto' && datos) {
    cuerpo = (
      <>
        <div className="grid">
          <Dato
            etiqueta={datos.miembro ? 'Tu correo (miembro del plan)' : 'Correo o usuario'}
            valor={datos.usuario}
            copiar="el usuario"
          />
          {datos.clave && datos.tipo !== 'correo' && (
            <Dato
              etiqueta={datos.miembro ? 'Tu clave' : 'Clave'}
              valor={datos.clave}
              copiar="la clave"
            />
          )}
          {!completa && datos.tipo === 'perfiles' && (
            <Dato etiqueta={datos.pin ? 'Perfil' : 'Perfil (sin PIN)'} valor={datos.perfil} />
          )}
          {datos.pin && <Dato etiqueta="PIN del perfil" valor={datos.pin} copiar="el PIN" />}
        </div>
        {datos.miembro && (
          <p className="text-[0.84rem] text-tinta-suave">
            Entras con tu propio correo: acepta la invitación al plan familiar que llega ahí.
          </p>
        )}
        {datos.tipo === 'correo' && (
          <p className="text-[0.84rem] text-tinta-suave">
            Al entrar te piden un código que llega al correo: pídelo aquí abajo o escríbenos.
          </p>
        )}
        <p className="text-xs text-tinta-tenue">
          {completa
            ? 'No cambies la clave ni el correo de la cuenta.'
            : 'Usa solo tu perfil y no cambies la clave, el correo ni los otros perfiles.'}{' '}
          Se ocultan solos en dos minutos.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <BotonCopiar
            texto={mensajeCompleto(perfil, datos)}
            etiqueta="todos los datos de la cuenta"
            rotulo={perfil.cambioReciente ? 'Copiar actualización' : 'Copiar todo'}
          />
          <span className="text-xs text-tinta-tenue">
            Copia el mensaje completo con todos los datos para enviarlo.
          </span>
        </div>
        {datos.contrato && (
          <details className="min-w-0">
            <summary className="cursor-pointer list-none text-[0.84rem] text-tinta-suave underline underline-offset-4 hover:text-tinta [&::-webkit-details-marker]:hidden">
              Ver mi contrato
            </summary>
            <div className="mt-2.5 grid gap-2 rounded-[0.875rem] border border-borde bg-white/[0.03] px-3.5 py-3">
              <pre className="max-h-80 overflow-auto font-mono text-[0.78rem] leading-relaxed whitespace-pre-wrap text-tinta-suave">
                {datos.contrato}
              </pre>
              <div className="justify-self-start">
                <BotonCopiar texto={datos.contrato} etiqueta="el contrato" />
              </div>
            </div>
          </details>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <details className="group min-w-0 flex-1">
            <summary className="cursor-pointer list-none text-[0.84rem] text-tinta-suave underline underline-offset-4 hover:text-tinta [&::-webkit-details-marker]:hidden">
              Condiciones del Servicio
            </summary>
            <div className="mt-2.5 grid gap-2.5 rounded-[0.875rem] border border-borde bg-white/[0.03] px-3.5 py-3 text-[0.8rem] leading-relaxed text-tinta-suave">
              <ul className="grid list-disc gap-1 pl-4">
                {CONDICIONES_SERVICIO.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <div>
                <h3 className="text-xs font-semibold tracking-wide text-tinta">
                  ATENCIÓN AL CLIENTE
                </h3>
                <p>Horario: 11:00 AM a 11:30 PM.</p>
              </div>
              <p className="font-medium text-tinta">
                Al recibir el servicio, el cliente acepta todas las condiciones.
              </p>
            </div>
          </details>
          <Boton
            tamano="sm"
            variante="fantasma"
            icono={<EyeOff className="size-3.5" aria-hidden="true" />}
            onClick={cerrar}
          >
            Ocultar
          </Boton>
        </div>
      </>
    );
  } else if (fase === 'confirmar') {
    cuerpo = (
      <div role="group" aria-label={`¿Mostrar ${que}?`} className="grid gap-2.5">
        <p className="text-[0.84rem] text-tinta-suave">
          <b className="text-tinta">Estos datos son solo para ti.</b> No los compartas: si otra
          persona entra, la cuenta se puede caer para todos. Queda registrado cada vez que se
          muestran.
        </p>
        {error && <MensajeError error={error} />}
        <div className="flex flex-wrap items-center gap-2.5">
          <Boton autoFocus tamano="sm" cargando={cargando} onClick={() => void mostrar()}>
            Mostrar {completa || perfil.tipo !== 'perfiles' ? 'correo y clave' : 'mis datos'}
          </Boton>
          <button type="button" className={claseEnlace} disabled={cargando} onClick={cerrar}>
            Cancelar
          </button>
        </div>
      </div>
    );
  }

  return (
    <article
      aria-labelledby={titulo}
      className={clsx(
        'grid min-w-0 overflow-hidden rounded-[1.125rem] border bg-[rgb(10_14_32/0.6)] transition-colors',
        abierto ? 'border-borde-fuerte' : 'border-borde',
      )}
    >
      {perfil.disponible ? (
        <button
          type="button"
          aria-expanded={abierto}
          aria-controls={cuerpoId}
          onClick={() => (abierto ? cerrar() : setFase('confirmar'))}
          className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-3.5 py-3 hover:bg-white/[0.02] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foco"
        >
          {miniatura}
          {textos}
          <ChevronDown
            aria-hidden="true"
            className={clsx(
              'size-4.5 text-tinta-tenue transition-transform',
              abierto && 'rotate-180',
            )}
          />
        </button>
      ) : (
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-3.5 py-3">
          {miniatura}
          {textos}
          <PildoraEstado texto="En espera" tono="cian" />
        </div>
      )}
      {perfil.cambioReciente && perfil.disponible && (
        <p className="border-t border-borde bg-cian/[0.06] px-3.5 py-2 text-[0.8rem] text-tinta-suave">
          <b className="text-tinta">Datos actualizados</b> el{' '}
          {fechaCorta.format(new Date(perfil.cambioReciente.en))}.{' '}
          {queCambio(perfil.cambioReciente.cambios)}. Ábrelo para ver los datos nuevos.
        </p>
      )}
      {(abierto || !perfil.disponible) && (
        <div id={cuerpoId} className="grid gap-3 border-t border-borde px-3.5 pt-1 pb-3.5">
          <div className="grid gap-3 pt-2.5">{cuerpo}</div>
          {perfil.disponible && perfil.cambiaClave && (
            <div className="border-t border-borde pt-3">
              <CambiarClave
                suscripcionId={perfil.suscripcionId}
                ruta={ruta}
                alTerminar={() => void mostrar()}
              />
            </div>
          )}
          {perfil.disponible && acciones.length ? (
            <div className="border-t border-borde pt-3">
              <BotonesProveedor
                suscripcionId={perfil.suscripcionId}
                ruta={ruta}
                acciones={acciones}
              />
            </div>
          ) : (
            perfil.disponible &&
            perfil.pideCodigos && (
              <div className="border-t border-borde pt-3">
                <PedirCodigo suscripcionId={perfil.suscripcionId} ruta={ruta} />
              </div>
            )
          )}
        </div>
      )}
    </article>
  );
}
