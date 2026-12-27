import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  define: { __BUILT__: JSON.stringify(new Date().toISOString()) }, // shown in the demo, to tell an old copy from a new one
  plugins: [react()],
  server: { port: 5173, fs: { allow: ['..'] } },
  // reaches phones that are a few years behind
  build: { target: ['es2022', 'safari16'] },
});
