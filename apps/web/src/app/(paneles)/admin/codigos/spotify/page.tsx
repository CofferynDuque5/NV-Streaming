import { redirect } from 'next/navigation';

/** La revisión de Spotify ya no se usa: vuelve a «Códigos por correo». */
export default function RevisionSpotifyAntes() {
  redirect('/admin/codigos');
}
