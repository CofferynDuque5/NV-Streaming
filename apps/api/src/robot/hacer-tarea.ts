import type { DiagnosticoRobot, LecturaPlataforma, PerfilWeb, TipoTareaRobot } from '@nv/shared';
import type { AdaptadorPlataforma, DatosCuenta } from './adaptador.js';
import { leerCuenta, nombreComparable } from './leer-plataformas.js';
import { ErrorCuenta, type Navegante } from './navegante.js';

/**
 * Lo que hace el robot dentro de la plataforma, igual en el servidor y en la PC
 * («Robot en tu PC»): no toca la base de datos, solo devuelve lo que hay que anotar.
 */

/** Lo que hace falta para el cambio (se guarda cifrado en la tarea). */
export interface DatosTarea {
  clave?: string;
  /** Corte de Apple TV: la clave que tenía la cuenta antes del corte (para entrar si no llega el código). */
  claveAnterior?: string;
  pin?: string;
  nombre?: string;
  nombreWeb?: string;
  codigo?: string;
  cliente?: string;
  /** Unir al plan (Spotify): la cuenta del cliente (correo y clave de miembro del cupo). */
  miembroCorreo?: string;
  miembroClave?: string;
}

export interface Resultado {
  lectura?: LecturaPlataforma;
  perfiles?: PerfilWeb[];
  mensaje: string | null;
  diagnostico?: DiagnosticoRobot | null;
  claveNueva?: string;
  /** Nombre que queda en el perfil del panel. */
  nombrePanel?: string;
  /** PIN que queda en el perfil del panel (null: sin PIN). */
  pin?: string | null;
}

/** ¿Está ese perfil en la lista de la web? */
export const tienePerfil = (lista: PerfilWeb[], nombre: string) =>
  lista.some((p) => nombreComparable(p.nombre) === nombreComparable(nombre));

/** Hace la tarea en la plataforma (la sesión ya está iniciada). */
export async function hacerTarea(
  tipo: TipoTareaRobot,
  a: AdaptadorPlataforma,
  n: Navegante,
  d: DatosCuenta,
  datos: DatosTarea,
): Promise<Resultado> {
  const perfiles = async () => a.perfiles(n, d);
  const falta = (que: string) =>
    new ErrorCuenta('NO_SE_PUDO', `Faltan datos para ${que}. Pídelo de nuevo.`);
  switch (tipo) {
    case 'revisar': {
      const p = await a.leer(n, d);
      const l = leerCuenta(a.plataforma, p.textoCuenta);
      const lectura: LecturaPlataforma = {
        ...l,
        perfiles: p.perfiles,
        dispositivos: p.dispositivos,
      };
      return {
        lectura,
        mensaje:
          l.situacion === 'desconocida'
            ? 'Entró, pero no se reconoció el estado de la suscripción. Revisa «Lo que vio».'
            : l.vencimiento
              ? null
              : 'Entró, pero no se encontró la fecha de vencimiento.',
        diagnostico: p.vista ?? (await n.diagnostico('leida')),
      };
    }
    case 'cambiar_clave': {
      if (!datos.clave) throw falta('cambiar la contraseña');
      await a.cambiarClave(n, d, datos.clave);
      // Lo que sigue en esta sesión ya usa la clave nueva.
      d.clave = datos.clave;
      return { claveNueva: datos.clave, mensaje: 'Contraseña cambiada y guardada en la web.' };
    }
    case 'cerrar_sesiones':
      await a.cerrarSesiones(n, d);
      return { mensaje: 'Se sacaron todos los dispositivos.' };
    // Solo las hace NV ACCESS (el servidor no se las da a NV Robot).
    case 'recuperar_clave':
    case 'enviar_codigo':
    case 'cortar_cliente':
    case 'cerrar_dispositivos':
    case 'activar_tv':
    case 'unir_plan':
    case 'flujo':
      throw new ErrorCuenta(
        'NO_SE_PUDO',
        'Esta tarea la hace NV ACCESS. Actualiza el programa de la PC.',
      );
    case 'crear_perfil': {
      if (!datos.nombre) throw falta('crear el perfil');
      await a.crearPerfil(n, d, datos.nombre);
      const lista = await perfiles();
      if (!tienePerfil(lista, datos.nombre)) {
        throw await n.error(
          'NO_SE_PUDO',
          `No apareció el perfil «${datos.nombre}» en la lista.`,
          'sin_perfil_nuevo',
        );
      }
      return { perfiles: lista, nombrePanel: datos.nombre, mensaje: 'Perfil creado.' };
    }
    case 'editar_perfil': {
      if (!datos.nombre || !datos.nombreWeb) throw falta('cambiar el nombre');
      await a.editarPerfil(n, d, datos.nombreWeb, datos.nombre);
      const lista = await perfiles();
      if (!tienePerfil(lista, datos.nombre)) {
        throw await n.error(
          'NO_SE_PUDO',
          `No apareció el perfil con el nombre «${datos.nombre}».`,
          'sin_nombre_nuevo',
        );
      }
      return { perfiles: lista, nombrePanel: datos.nombre, mensaje: 'Nombre cambiado.' };
    }
    case 'borrar_perfil': {
      if (!datos.nombreWeb) throw falta('borrar el perfil');
      await a.borrarPerfil(n, d, datos.nombreWeb);
      const lista = await perfiles();
      if (tienePerfil(lista, datos.nombreWeb)) {
        throw await n.error(
          'NO_SE_PUDO',
          `El perfil «${datos.nombreWeb}» sigue en la lista.`,
          'perfil_sigue',
        );
      }
      return { perfiles: lista, mensaje: 'Perfil borrado de la plataforma.' };
    }
    case 'poner_pin': {
      if (!datos.nombreWeb || !datos.pin) throw falta('poner el PIN');
      await a.ponerPin(n, d, datos.nombreWeb, datos.pin);
      const lista = await perfiles();
      const p = lista.find(
        (x) => nombreComparable(x.nombre) === nombreComparable(datos.nombreWeb!),
      );
      if (p && p.conPin === false) {
        throw await n.error('NO_SE_PUDO', 'El perfil sigue sin PIN.', 'sin_pin');
      }
      return { perfiles: lista, pin: datos.pin, mensaje: 'PIN puesto.' };
    }
    case 'quitar_pin': {
      if (!datos.nombreWeb) throw falta('quitar el PIN');
      await a.quitarPin(n, d, datos.nombreWeb);
      const lista = await perfiles();
      const p = lista.find(
        (x) => nombreComparable(x.nombre) === nombreComparable(datos.nombreWeb!),
      );
      if (p && p.conPin === true) {
        throw await n.error('NO_SE_PUDO', 'El perfil sigue con PIN.', 'con_pin');
      }
      return { perfiles: lista, pin: null, mensaje: 'PIN quitado.' };
    }
  }
}
