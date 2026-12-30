import type { PanelAvisosWhatsApp } from '@nv/shared';
import type { Metadata } from 'next';
import { AvisosWhatsApp } from '@/componentes/admin/avisos-whatsapp';
import { PestanasAutomatizaciones } from '@/componentes/admin/piezas-automatizaciones';
import { Alerta } from '@/componentes/ui/alerta';
import { CabeceraPagina } from '@/componentes/ui/cabecera-pagina';
import { leerApi } from '@/lib/api-servidor';
import { requerirSesion } from '@/lib/sesion';

export const metadata: Metadata = { title: 'Avisos por WhatsApp' };

export default async function PaginaAvisosWhatsApp() {
  const sesion = await requerirSesion({ permiso: 'automatizaciones.ver' });
  const { datos: panel } = await leerApi<PanelAvisosWhatsApp>('/avisos-whatsapp');
  return (
    <>
      <CabeceraPagina
        titulo="Avisos por WhatsApp"
        descripcion="Los avisos automáticos salen de tu número vinculado con código QR, de uno en uno. Las horas son de Venezuela."
      />
      <PestanasAutomatizaciones vista="whatsapp" />
      {panel ? (
        <AvisosWhatsApp
          panel={panel}
          editable={sesion.permisos.includes('automatizaciones.configurar')}
        />
      ) : (
        <Alerta tono="peligro" titulo="No pudimos cargar los avisos por WhatsApp">
          Recarga la página. Si sigue fallando, revisa que la API esté en marcha.
        </Alerta>
      )}
    </>
  );
}
