import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  resolve: { alias: { '@shared': fileURLToPath(new URL('./shared/index.ts', import.meta.url)) } },
  build: { outDir: '../dist/web', emptyOutDir: true, target: 'chrome100' },
  server: { proxy: { '/api': 'http://127.0.0.1:8916', '/ws': { target: 'ws://127.0.0.1:8916', ws: true } } },
});
