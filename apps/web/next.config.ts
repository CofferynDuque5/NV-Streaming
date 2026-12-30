import type { NextConfig } from 'next';
import { politicaContenido } from './src/lib/csp';

const API = process.env.API_URL_INTERNA ?? 'http://localhost:4000';

const cabecerasSeguridad = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

// Producción con Docker (apps/web/Dockerfile): servidor autónomo con solo los archivos
// que usa. En desarrollo y en CI no cambia nada.
const autonomo = process.env.WEB_SALIDA === 'standalone';

const config: NextConfig = {
  // Sin el indicador de Next.js (la «N» de la esquina) al probar en local.
  devIndicators: false,
  poweredByHeader: false,
  reactStrictMode: true,
  ...(autonomo ? { output: 'standalone' as const } : {}),
  experimental: {
    // Menos archivos de JavaScript y más grandes: en móviles lentos cada petición extra
    // retrasa la primera pintura más que unos KB repetidos entre páginas.
    turbopackChunking: { requestCost: 400_000, minChunkSize: 60_000 },
    // Las reescrituras a /api cortan a los 30 s por defecto; el asistente con el modelo
    // local puede tardar hasta un par de minutos en contestar.
    proxyTimeout: 150_000,
    // Sin Caddy delante (desarrollo, pruebas), /api pasa por Next.js, que corta el cuerpo a
    // los 10 MB: el ZIP de imágenes del sitio llega a 30 MB y los comprobantes a 20 MB.
    proxyClientMaxBodySize: '32mb',
    // En contenedores (LXC/Proxmox) Next.js ve los núcleos del equipo anfitrión (p. ej.
    // 87) y lanza un proceso por cada uno al «Collecting page data»: en un VPS de 6 GB la
    // memoria se agota y la compilación se queda congelada. Con 2 basta y no se atasca.
    ...(autonomo ? { cpus: Number(process.env.WEB_COMPILAR_NUCLEOS) || 2 } : {}),
  },
  // La web y la API comparten origen: el navegador llama a /api y Next.js lo reenvía.
  // Así la cookie de sesión es de primera parte y no hace falta CORS.
  async rewrites() {
    return [{ source: '/api/:ruta*', destination: `${API}/api/:ruta*` }];
  },
  async headers() {
    return [
      { source: '/:ruta*', headers: cabecerasSeguridad },
      // Las páginas reciben su política en src/proxy.ts, con un nonce por visita. Aquí van
      // las rutas que el proxy no toca (el complemento exacto de su «matcher»).
      {
        source: '/:ruta(api/.*|_next/.*|.*\\.[a-z0-9]+)',
        headers: [{ key: 'Content-Security-Policy', value: politicaContenido() }],
      },
    ];
  },
};

export default config;
