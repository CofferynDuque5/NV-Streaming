import type { PanelAutomatizaciones, RobotPcPublico } from '@nv/shared';
import type { Metadata } from 'next';
import { InterruptorAutomatizacion } from '@/componentes/admin/automatizaciones';
import { Volver } from '@/componentes/admin/piezas-crm';
import { RobotEnPc } from '@/componentes/admin/robot-en-pc';
import { Alerta } from '@/componentes/ui/alerta';
import { CabeceraPagina } from '@/componentes/ui/cabecera-pagina';
import { Tarjeta } from '@/componentes/ui/tarjeta';
import { leerApi } from '@/lib/api-servidor';
import { requerirSesion } from '@/lib/sesion';

export const metadata: Metadata = { title: 'Gestión automática · Automatizaciones' };

/**
 * «Gestión automática» en Automatizaciones: el interruptor, la llave de la PC con NV ACCESS,
 * la dirección del panel y si está conectada.
 */
export default async function GestionAutomatica() {
  const sesion = await requerirSesion({ permiso: 'cuentas.gestionar' });
  const puedeConfigurar = sesion.permisos.includes('automatizaciones.configurar');
  const [pcs, panel] = await Promise.all([
    leerApi<RobotPcPublico[]>('/gestion-automatica/pcs').then((r) => r.datos),
    leerApi<PanelAutomatizaciones>('/automatizaciones').then((r) => r.datos),
  ]);
  const activa =
    panel?.automatizaciones.find((a) => a.tipo === 'gestion_automatica')?.activa ?? true;

  return (
    <>
      <Volver href="/admin/automatizaciones">Automatizaciones</Volver>
      <CabeceraPagina
        titulo="Gestión automática"
        descripcion="NV ACCESS, en tu PC, revisa y cambia tus cuentas (vencimiento, contraseña, dispositivos, perfiles y PIN). Aquí la enciendes o la apagas, creas la llave de tu PC, copias la dirección del panel y ves si está conectada. Las tareas pendientes se manejan en NV ACCESS."
        acciones={
          puedeConfigurar ? (
            <InterruptorAutomatizacion
              tipo="gestion_automatica"
              nombre="Gestión automática"
              activa={activa}
            />
          ) : undefined
        }
      />
      {!activa && (
        <Alerta tono="aviso">
          Está apagada: NV ACCESS no recibe tareas ni puede pedir nuevas. La llave de tu PC sigue
          guardada.
        </Alerta>
      )}
      {pcs ? (
        <Tarjeta>
          <div className="grid gap-4 p-5 sm:p-6">
            <RobotEnPc pcs={pcs} puedeVincular={sesion.permisos.includes('cuentas.revelar')} />
          </div>
        </Tarjeta>
      ) : (
        <Alerta tono="peligro">No pudimos cargar la conexión. Recarga la página.</Alerta>
      )}
    </>
  );
}
