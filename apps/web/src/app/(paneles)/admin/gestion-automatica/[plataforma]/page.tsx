import { redirect } from 'next/navigation';

/** «Gestión automática» ya no existe: la conexión con NV ACCESS vive en Automatizaciones. */
export default function GestionAutomaticaAntes() {
  redirect('/admin/automatizaciones/nv-access');
}
