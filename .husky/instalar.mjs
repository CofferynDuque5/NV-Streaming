// Activa los ganchos de Git al hacer `pnpm install`. No hace nada en producción, en CI, en
// las imágenes de Docker ni si el proyecto se descargó sin Git (ZIP).
import { existsSync } from 'node:fs';

if (process.env.NODE_ENV === 'production' || process.env.CI || !existsSync('.git')) process.exit(0);
try {
  const { default: husky } = await import('husky');
  const aviso = husky();
  if (aviso) console.log(aviso);
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}
