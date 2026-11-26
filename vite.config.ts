import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { realpathSync } from 'node:fs';
import { cwd } from 'node:process';

export default defineConfig({
  root: realpathSync(cwd()),
  plugins: [react()],
  clearScreen: false,
  build: {
    chunkSizeWarningLimit: 700,
  },
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
  },
});
