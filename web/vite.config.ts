import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { type Plugin, defineConfig } from 'vite';

// The demo carries PGlite's start files inside the code, compressed: some hosts only serve .data files as downloads.
const startFiles = (): Plugin => ({
  name: 'pglite-start-files',
  resolveId: (id) => (id === 'virtual:pglite-start-files' ? `\0${id}` : undefined),
  load: (id) => (id === '\0virtual:pglite-start-files'
    ? `export default ${JSON.stringify(gzipSync(readFileSync(new URL('../node_modules/@electric-sql/pglite/dist/pglite.data', import.meta.url)), { level: 9 }).toString('base64'))}` : undefined),
  generateBundle: (_, bundle) => { for (const f of Object.keys(bundle)) if (f.endsWith('.data')) delete bundle[f]; },
});

export default defineConfig({
  base: './',
  plugins: [react(), startFiles()],
  server: { port: 5173, fs: { allow: ['..'] } },
  // PGlite finds its database files next to its own code
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  build: { target: 'es2023', chunkSizeWarningLimit: 3500 },
});
