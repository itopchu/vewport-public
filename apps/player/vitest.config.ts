import { defineConfig } from 'vitest/config';
import path from 'node:path';

/**
 * Session 6.2 — first committed vitest scaffold for the player.
 * Mirrors `packages/animation-engine/vitest.config.ts` with jsdom
 * (PlayerEngine reaches into `window.location.reload`, `window.setTimeout`,
 * and friends through its renderer/socket collaborators).
 *
 * Tests live under `src/**\/__tests__/**\/*.spec.ts`. The `@/` path alias
 * mirrors `tsconfig.json` so imports inside tests can use `@/engine/...`.
 */

// Minimal structural type for the Rollup/Vite plugin authored below — same
// shape used by apps/web/vitest.config.ts (vite's `Plugin` type isn't
// re-exported from `vitest/config`, and `vite` isn't a direct devDep here).
interface ResolveIdPlugin {
  name: string;
  enforce: 'pre' | 'post';
  resolveId(source: string): string | null;
}

// The `@vewport/*` workspace packages: after the @signagecraft→@vewport scope
// rename, vite no longer auto-resolves these via pnpm's nested symlinks (the
// rename left the app-level node_modules symlinks unreliable for vite's
// resolver — same root cause documented in apps/web/vitest.config.ts). So we
// hard-point each at a known-good on-disk path via a `pre` plugin, which fires
// regardless of importer location (vite's `resolve.alias` does NOT fire for
// imports coming from outside this app's project root).
//
//   - shared-types → its TS source (small, pure; no transitive bare deps to
//     chase, and avoids any stale-dist risk).
//   - renderer / animation-engine → their compiled dist (already on the
//     @vewport scope; rebuild dists after editing package src — see the
//     workspace-dist-rebuild note). Their dists only re-export
//     `@vewport/shared-types` (aliased here) plus leaf externals (hls.js,
//     qrcode, gsap) that resolve from the workspace store normally.
const sharedTypesSrc = path
  .resolve(__dirname, '../../packages/shared-types/src/index.ts')
  .split(path.sep)
  .join('/');
const rendererDist = path
  .resolve(__dirname, '../../packages/renderer/dist/index.js')
  .split(path.sep)
  .join('/');
const animationEngineDist = path
  .resolve(__dirname, '../../packages/animation-engine/dist/index.js')
  .split(path.sep)
  .join('/');

const workspaceAliasPlugin: ResolveIdPlugin = {
  name: 'vewport-workspace-alias',
  enforce: 'pre',
  resolveId(source: string): string | null {
    if (source === '@vewport/shared-types') return sharedTypesSrc;
    if (source === '@vewport/renderer') return rendererDist;
    if (source === '@vewport/animation-engine') return animationEngineDist;
    return null;
  },
};

export default defineConfig({
  cacheDir: process.env.CODEX_RUN_TEMP ? path.join(process.env.CODEX_RUN_TEMP, 'player-vite') : undefined,
  plugins: [workspaceAliasPlugin],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
    conditions: ['browser', 'module', 'development|production', 'import', 'default'],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/__tests__/**/*.spec.ts'],
    // env.ts validates VITE_API_URL + VITE_WS_URL at import time. Provide
    // deterministic values so the suite is self-contained: CI does not set them
    // (only the dev/runtime container does), and every test mocks its network /
    // socket I/O, so these values are inert — they just satisfy the boot guard.
    env: {
      VITE_API_URL: 'http://localhost:4400/v1',
      VITE_WS_URL: 'ws://localhost:4400',
    },
    // Bound the worker pool. Vitest otherwise sizes it from the HOST's core
    // count, and each worker carries its own jsdom. Preserve the existing
    // four-worker ceiling after the Vitest4 pool migration. Container memory
    // acceptance remains a separate check; focused local runs use one worker.
    maxWorkers: 4,
  },
});
