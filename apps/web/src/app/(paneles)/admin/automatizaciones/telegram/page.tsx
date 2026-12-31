import type { PanelTelegram } from '@nv/shared';
import type { Metadata } from 'next';
import { AvisosTelegram } from '@/componentes/admin/avisos-telegram';
import { PestanasAutomatizaciones } from '@/componentes/admin/piezas-automatizaciones';
import { Alerta } from '@/componentes/ui/alerta';
import { CabeceraPagina } from '@/componentes/ui/cabecera-pagina';
import { leerApi } from '@/lib/api-servidor';
import { requerirSesion } from '@/lib/sesion';

export const metadata: Metadata = { title: 'Avisos por Telegram' };

export default async function PaginaAvisosTelegram() {
  const sesion = await requerirSesion({ permiso: 'automatizaciones.ver' });
  const { datos: panel } = await leerApi<PanelTelegram>('/telegram');
  return (
    <>
      <CabeceraPagina
        titulo="Avisos por Telegram"
        descripcion="Las mismas automatizaciones, enviadas por el bot de tu empresa a quien lo vinculó."
      />
      <PestanasAutomatizaciones vista="telegram" />
      {panel ? (
        <AvisosTelegram
          key={panel.bot?.usuario ?? 'sin-bot'}
          panel={panel}
          editable={sesion.permisos.includes('automatizaciones.configurar')}
        />
      ) : (
        <Alerta tono="peligro" titulo="No pudimos cargar los avisos por Telegram">
          Recarga la página. Si sigue fallando, revisa que la API esté en marcha.
        </Alerta>
      )}
    </>
  );
}
