import type { Config } from 'jest';
import path from 'node:path';

/**
 * Minimal jest config for the API. Unit tests only — no Postgres spin-up.
 * Session 4.4 ships the first committed API specs (ScheduleResolverService);
 * subsequent sessions can grow this into an e2e jest config as Decision #27
 * follow-up implies.
 */
const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'js', 'json'],
  testMatch: ['<rootDir>/src/**/__tests__/**/*.spec.ts'],
  rootDir: '.',
  ...(process.env.CODEX_RUN_TEMP
    ? { cacheDirectory: path.join(process.env.CODEX_RUN_TEMP, 'api-jest') }
    : {}),
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.json',
        // Reflect-metadata is loaded once per run via setup below.
        diagnostics: false,
      },
    ],
  },
  setupFiles: ['reflect-metadata'],
  // Runs after the test framework is installed, once per spec file — registers a
  // global afterEach that restores real timers so no spec can leak fake timers
  // into another spec sharing a CI jest worker. See jest.setup-after-env.ts.
  setupFilesAfterEnv: ['<rootDir>/jest.setup-after-env.ts'],
  moduleNameMapper: {
    // shared-types is a workspace package resolved via pnpm; jest needs help.
    '^@vewport/shared-types$': '<rootDir>/../../packages/shared-types/src/index.ts',
  },
};

export default config;
