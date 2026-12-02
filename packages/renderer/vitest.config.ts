import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  cacheDir: process.env.CODEX_RUN_TEMP ? path.join(process.env.CODEX_RUN_TEMP, 'renderer-vite') : undefined,
  test: {
    environment: 'jsdom',
    include: ['src/**/*.spec.ts'],
    globals: false,
  },
});
