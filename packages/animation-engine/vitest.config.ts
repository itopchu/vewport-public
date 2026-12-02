import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    conditions: ['browser', 'module', 'development|production', 'import', 'default'],
  },
  test: {
    globals: false,
    environment: 'jsdom',
    include: ['src/**/__tests__/**/*.spec.ts'],
  },
});
