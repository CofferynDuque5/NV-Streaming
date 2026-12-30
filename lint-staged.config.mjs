/** Antes de cada commit: Prettier y ESLint, solo en los archivos que se van a guardar. */
const formato = 'prettier --write --ignore-unknown';

export default {
  // La web tiene sus propias reglas de lint: eslint se ejecuta desde apps/web.
  'apps/web/**/*.{ts,tsx,mjs}': (archivos) => [
    `pnpm --filter @nv/web exec eslint --fix ${archivos.map((a) => JSON.stringify(a)).join(' ')}`,
  ],
  '{apps/api,packages/*}/**/*.{ts,mjs}': 'eslint --fix',
  '*': formato,
};
