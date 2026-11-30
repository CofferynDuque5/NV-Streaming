import type { Metadata } from 'next';
import { PaginaPlataforma } from '../pagina-plataforma';

export const metadata: Metadata = { title: 'Disney+ · Gestión automática' };

export default function GestionDisney() {
  return <PaginaPlataforma plataforma="disney" />;
}
