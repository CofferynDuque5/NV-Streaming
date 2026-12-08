import { redirect } from 'next/navigation';

/** Spotify ya no va en «Gestión automática»: la sección abre en Disney+. */
export default function GestionSpotifyAntes() {
  redirect('/admin/gestion-automatica/disney');
}
