import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { servicioDe } from '@/lib/servicio-tienda';

/**
 * Comprueba que el servicio exista antes de enviar nada: con el indicador de carga
 * (loading.tsx) la página ya se está enviando y un servicio inexistente respondería
 * 200 en vez de 404, y los buscadores lo guardarían.
 */
export default async function LayoutServicio({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ servicio: string }>;
}) {
  if (!(await servicioDe((await params).servicio))) notFound();
  return children;
}
