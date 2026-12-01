import type { SalidaRobot } from '@nv/shared';

/**
 * Dirección del túnel al internet de la PC: la ventana `ssh -R` que se deja abierta en
 * la PC publica un SOCKS en la red de Docker del servidor (ver infra/activar-internet-casa.sh).
 */
export function tunelCasa(): string {
  return process.env['ROBOT_TUNEL_CASA']?.trim() || 'socks5://host.docker.internal:1080';
}

/** Comando que se corre en la PC (lo deja infra/activar-internet-casa.sh en el .env). */
export function comandoTunel(): string | null {
  return process.env['ROBOT_TUNEL_COMANDO']?.trim() || null;
}

export function esSalida(valor: string | null | undefined): SalidaRobot {
  return valor === 'casa' || valor === 'servidor' ? valor : 'proxy';
}

/**
 * Entorno del robot según por dónde debe salir. «proxy» deja el proxy guardado tal cual;
 * «casa» lo cambia por el túnel (sin país: la IP es la de tu internet); «servidor» lo quita.
 */
export function conSalida(entorno: NodeJS.ProcessEnv, salida: SalidaRobot): NodeJS.ProcessEnv {
  if (salida === 'casa') {
    return { SPOTIFY_PROXY: tunelCasa(), SPOTIFY_PROXY_PAIS: '', ROBOT_SALIDA: 'casa' };
  }
  if (salida === 'servidor') {
    return { SPOTIFY_PROXY: '', SPOTIFY_PROXY_PAIS: '', ROBOT_SALIDA: 'servidor' };
  }
  return { ...entorno, ROBOT_SALIDA: 'proxy' };
}

/** Por dónde salió, según el entorno que recibió el robot. */
export function salidaDe(entorno: NodeJS.ProcessEnv): SalidaRobot {
  return esSalida(entorno['ROBOT_SALIDA']);
}

/** Aviso cuando no se pudo salir a internet por la vía elegida. */
export function avisoSinSalida(salida: SalidaRobot): string {
  return salida === 'casa'
    ? 'No llega a tu internet. Abre en tu PC la ventana del túnel (el comando ssh -N -R …) y déjala abierta.'
    : 'El proxy no respondió. Revisa la dirección, el usuario, la clave y que tengas saldo.';
}
