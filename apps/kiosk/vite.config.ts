import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * Kiosk runtime — a standalone interactive order-view SPA, deliberately separate
 * from the dashboard (`app.vewport`) and the signage player. It is loaded by the
 * player overlay in an iframe (cross-origin) and renders a first-party template
 * from the bridge `init` context. Dev server on 4404 (4402 = player, 4403 =
 * marketing); `host: true` so the container binds 0.0.0.0.
 */
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@vewport/shared-types': path.resolve(
        __dirname,
        '../../packages/shared-types/src',
      ),
    },
  },
  server: {
    port: 4404,
    strictPort: true,
    host: true,
  },
  preview: {
    port: 4404,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: mode !== 'production',
    target: 'es2022',
  },
}));
