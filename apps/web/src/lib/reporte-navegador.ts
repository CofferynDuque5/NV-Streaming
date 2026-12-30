let enviados = 0;

/**
 * Avisa al propio servidor de un error del navegador; él lo reenvía a Sentry o GlitchTip.
 * Así la política de contenido sigue sin permitir conexiones a terceros. Solo si el
 * servidor lo tiene activado (`data-reporte` en <html>) y como mucho 5 por visita.
 */
export function reportarErrorNavegador(e: unknown): void {
  if (!(e instanceof Error) || !('reporte' in document.documentElement.dataset)) return;
  if (++enviados > 5) return;
  const cuerpo = JSON.stringify({
    nombre: e.name.slice(0, 60),
    mensaje: e.message.slice(0, 1000),
    pila: e.stack?.slice(0, 6000),
    ruta: location.pathname.slice(0, 300),
  });
  void fetch('/reporte-errores', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: cuerpo,
    keepalive: true,
  }).catch(() => undefined);
}
