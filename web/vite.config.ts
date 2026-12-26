import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: { port: 5173, fs: { allow: ['..'] } },
  // reaches phones that are a few years behind
  build: { target: ['es2022', 'safari16'] },
});
