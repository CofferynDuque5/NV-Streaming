import { esPlataformaRobot, NOMBRE_PLATAFORMA_ROBOT } from '@nv/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PaginaPlataforma } from '../pagina-plataforma';

type Props = { params: Promise<{ plataforma: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { plataforma } = await params;
  return {
    title: esPlataformaRobot(plataforma)
      ? `${NOMBRE_PLATAFORMA_ROBOT[plataforma]} · Gestión automática`
      : 'Gestión automática',
  };
}

/** Una plataforma de «Gestión automática» (Disney+, Prime Video, Netflix, HBO Max…). */
export default async function GestionPlataformaPagina({ params }: Props) {
  const { plataforma } = await params;
  if (!esPlataformaRobot(plataforma)) notFound();
  return <PaginaPlataforma plataforma={plataforma} />;
}
