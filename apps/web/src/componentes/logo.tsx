import clsx from 'clsx';
import Link from 'next/link';

/**
 * Imagen de la marca en AVIF (la mitad de peso), con WebP para navegadores antiguos. Está
 * en todas las páginas y arriba del todo: lo que pesa retrasa la primera pintura en móviles.
 */
export function ImagenMarca({
  archivo,
  ...resto
}: {
  archivo: 'marca' | 'isotipo';
  width: number;
  height: number;
  className?: string;
}) {
  return (
    <picture className="contents">
      <source srcSet={`/marca/${archivo}.avif`} type="image/avif" />
      <img src={`/marca/${archivo}.webp`} alt="" decoding="async" {...resto} />
    </picture>
  );
}

/** Isotipo NV: el monograma del logo oficial (1 KB, nítido hasta 42 px). */
export function Isotipo({ className }: { className?: string }) {
  return (
    <ImagenMarca
      archivo="isotipo"
      width={32}
      height={32}
      className={clsx('size-8 shrink-0 rounded-[9px] bg-black ring-1 ring-white/10', className)}
    />
  );
}

export function Logo({ href = '/', className }: { href?: string; className?: string }) {
  return (
    <Link
      href={href}
      className={clsx('inline-flex items-center gap-2.5 rounded-lg', className)}
      aria-label="NV Streaming, inicio"
    >
      <Isotipo />
      <span className="font-titulo text-[1.05rem] font-semibold tracking-tight whitespace-nowrap">
        NV <span className="font-medium text-tinta-suave max-[400px]:sr-only">Streaming</span>
      </span>
    </Link>
  );
}

/** Logo de la tienda: la marca NV y «Streaming · Nathan y Valeryn». */
/** `compacto`: en el teléfono, sin el subtítulo (deja sitio a un sello al lado). */
export function LogoTienda({ className, compacto }: { className?: string; compacto?: boolean }) {
  return (
    <Link
      href="/"
      className={clsx('nv-logo inline-flex shrink-0 items-center gap-2 rounded-lg', className)}
      aria-label="NV Streaming, inicio"
    >
      <ImagenMarca archivo="marca" width={62} height={48} className="h-10 w-auto nav:h-12" />
      <span className="grid leading-none">
        <b
          className={clsx(
            'font-titulo text-[0.95rem] font-extrabold tracking-[0.28em] nav:text-[1.05rem]',
            compacto && 'max-[26.25rem]:tracking-[0.2em]',
          )}
        >
          STREAMING
        </b>
        <span
          className={clsx(
            'texto-degradado mt-1 text-[0.58rem] font-bold tracking-[0.2em] whitespace-nowrap',
            compacto && 'max-sm:hidden',
          )}
        >
          NATHAN Y VALERYN
        </span>
      </span>
    </Link>
  );
}
