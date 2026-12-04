// Empaca en un solo archivo el programa NV Robot para la PC («Robot en tu PC»).
// Lo sirve la API en /api/v1/robot-pc/programa. Solo necesita playwright-core en la PC.
import { build } from 'esbuild';

await build({
  entryPoints: [new URL('../src/robot/pc/nv-robot.ts', import.meta.url).pathname],
  outfile: new URL('../dist/robot-pc/nv-robot.mjs', import.meta.url).pathname,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  external: ['playwright-core'],
  legalComments: 'none',
  logLevel: 'warning',
});
