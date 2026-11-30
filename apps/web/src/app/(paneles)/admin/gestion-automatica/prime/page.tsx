import type { Metadata } from 'next';
import { PaginaPlataforma } from '../pagina-plataforma';

export const metadata: Metadata = { title: 'Prime Video · Gestión automática' };

export default function GestionPrime() {
  return <PaginaPlataforma plataforma="prime" />;
}
