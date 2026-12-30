import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { InstalarAppDiferido } from '@/componentes/ui/instalar-app-diferido';
import { ProveedorNotificaciones } from '@/componentes/ui/notificaciones';
import { fuenteTexto, fuenteTitulo } from '@/lib/fuentes';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'NV Streaming', template: '%s · NV Streaming' },
  description:
    'Servicios de streaming autorizados, con activación, pagos y soporte en un solo lugar.',
  applicationName: 'NV Streaming',
  // Las imágenes para compartir (opengraph-image.jpg) necesitan la dirección pública del sitio.
  metadataBase: new URL(process.env.WEB_ORIGEN ?? 'http://localhost:3000'),
  openGraph: {
    type: 'website',
    locale: 'es',
    siteName: 'NV Streaming',
  },
  twitter: { card: 'summary_large_image' },
  // En iPhone, «Agregar a inicio» la abre a pantalla completa con su nombre.
  appleWebApp: { capable: true, title: 'NV Streaming', statusBarStyle: 'black-translucent' },
};

export const viewport: Viewport = {
  themeColor: '#04050d',
  colorScheme: 'dark',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Cada página se genera en cada visita: una página guardada no podría llevar el nonce de
  // la política de contenido y el navegador bloquearía sus scripts (ver lib/csp.ts).
  await connection();

  return (
    <html
      lang="es"
      className={`${fuenteTexto.variable} ${fuenteTitulo.variable}`}
      // Le dice al navegador si hay dónde reportar errores (lib/reporte-navegador.ts).
      data-reporte={process.env.SENTRY_DSN ? '' : undefined}
    >
      <body>
        <ProveedorNotificaciones>{children}</ProveedorNotificaciones>
        <InstalarAppDiferido />
      </body>
    </html>
  );
}
