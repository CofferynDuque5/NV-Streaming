import { redirect } from 'next/navigation';

/** La revisión de Spotify ahora vive en «Gestión automática». */
export default function RevisionSpotifyAntes() {
  redirect('/admin/gestion-automatica/spotify');
}
