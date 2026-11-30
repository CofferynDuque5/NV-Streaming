import { type ListaRobotPublica, NOMBRE_PLATAFORMA_ROBOT, type PlataformaRobot } from '@nv/shared';
import { GestionPlataforma } from '@/componentes/admin/gestion-plataforma';
import { Alerta } from '@/componentes/ui/alerta';
import { CabeceraPagina } from '@/componentes/ui/cabecera-pagina';
import { Tarjeta } from '@/componentes/ui/tarjeta';
import { leerApi } from '@/lib/api-servidor';
import { requerirSesion } from '@/lib/sesion';

/** Página de una plataforma de «Gestión automática» (Disney+ o Prime Video). */
export async function PaginaPlataforma({ plataforma }: { plataforma: PlataformaRobot }) {
  const sesion = await requerirSesion({ permiso: 'cuentas.ver' });
  const nombre = NOMBRE_PLATAFORMA_ROBOT[plataforma];
  const datos = await leerApi<ListaRobotPublica>(`/gestion-automatica/${plataforma}`).then(
    (r) => r.datos,
  );
  return (
    <>
      <CabeceraPagina
        titulo={nombre}
        descripcion={`El robot entra a tus cuentas de ${nombre} y revisa el vencimiento, si el pago falló, el plan, los perfiles y los dispositivos. También cambia la contraseña, saca dispositivos y crea, renombra o borra perfiles y sus PIN. Solo corre cuando pulsas un botón. Si la cuenta está al día, se actualiza su fecha de vencimiento en la web; con pago fallido, pausa o caída no se cambia nada y sale un aviso en rojo.`}
      />
      {datos ? (
        <Tarjeta>
          <GestionPlataforma
            datos={datos}
            puedeGestionar={sesion.permisos.includes('cuentas.gestionar')}
            puedeAyudar={sesion.permisos.includes('cuentas.revelar')}
          />
        </Tarjeta>
      ) : (
        <Alerta tono="peligro">No pudimos cargar las cuentas. Recarga la página.</Alerta>
      )}
    </>
  );
}
