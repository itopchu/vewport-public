import { vi, afterEach } from 'vitest';

/**
 * Pure-JS canvas mock wiring. `jest-canvas-mock` references a global
 * `jest` object which Vitest does not expose, so we alias Vitest's
 * `vi` to `global.jest` BEFORE loading the mock module.
 *
 * We use a dynamic import (not a top-level `import`) because ES module
 * imports are hoisted above all other statements — if we used a static
 * import for `jest-canvas-mock`, it would evaluate before our alias
 * assignment and crash with "jest is not defined".
 *
 * We do this ourselves (instead of leaning on `vitest-canvas-mock`)
 * because that wrapper registers an `afterAll` hook that deletes
 * `global.jest`, which breaks the mock for every test file after the
 * first. Setting the alias once here lets all files share one working
 * mock for the lifetime of the worker.
 */
(globalThis as unknown as { jest: typeof vi }).jest = vi;
await import('jest-canvas-mock');

/**
 * Some jsdom builds strip `crypto.randomUUID`. The `uuid` package
 * falls through to `Math.random` in that case which is fine for tests,
 * but we guarantee presence so `crypto.randomUUID()`-style checks work.
 */
if (typeof globalThis.crypto === 'undefined') {
  Object.defineProperty(globalThis, 'crypto', {
    value: {
      randomUUID: (): string =>
        '00000000-0000-4000-8000-000000000000'.replace(/[018]/g, (c) => {
          const r = Math.floor(Math.random() * 16);
          const v = c === '8' ? (r & 0x3) | 0x8 : r;
          return v.toString(16);
        }),
    },
    writable: true,
    configurable: true,
  });
}

afterEach(() => {
  document.body.innerHTML = '';
});
