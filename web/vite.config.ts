import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: { port: 5173, fs: { allow: ['..'] } },
  // PGlite finds its database files next to its own code
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  build: { target: 'es2023', chunkSizeWarningLimit: 1500 },
});
