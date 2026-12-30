import { reportarErrorNavegador } from '@/lib/reporte-navegador';

addEventListener('error', (e) => reportarErrorNavegador(e.error));
addEventListener('unhandledrejection', (e) => reportarErrorNavegador(e.reason));
