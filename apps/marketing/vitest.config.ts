import { defineConfig } from 'vitest/config';
import path from 'node:path';

/**
 * Vitest config for the marketing app.
 *
 * Pure-function tests for now (i18n helpers, sitemap shape, JSON-LD
 * builders). DOM-rendering tests can be added later by setting
 * `environment: 'jsdom'` and adding @testing-library/react. Sticking
 * with the default 'node' environment keeps the suite fast and
 * dep-light.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    globals: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
