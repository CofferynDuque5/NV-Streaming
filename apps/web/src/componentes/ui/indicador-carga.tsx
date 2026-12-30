import clsx from 'clsx';

/** Aro que gira, para avisar en línea que un dato se está calculando. */
export function AroCarga({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={clsx(
        'inline-block size-4 shrink-0 animate-spin rounded-full border-2 border-borde-fuerte border-t-cian motion-reduce:animate-none',
        className,
      )}
    />
  );
}

/**
 * Lo que se ve mientras llega una página: solo un aro discreto, sin imitar el
 * contenido (regla del proyecto: nada de «skeletons»). Aparece con un pequeño
 * retraso para no parpadear cuando la página llega enseguida. Llena la pantalla para que
 * el pie no se vea y salte al llegar el contenido.
 */
export function IndicadorCarga({ texto = 'Cargando…' }: { texto?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="grid h-screen place-items-start justify-items-center pt-[35vh] [animation:nv-entrar_0.2s_ease_0.15s_both]"
    >
      <AroCarga className="size-8" />
      <span className="sr-only">{texto}</span>
    </div>
  );
}
