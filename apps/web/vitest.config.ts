import { defineConfig } from 'vitest/config';
import path from 'node:path';

// Minimal structural type for the Rollup/Vite plugin we author below.
// We only need `name`, `enforce`, and `resolveId`; defining it inline
// avoids depending on the `vite` package's `Plugin` type, which isn't
// re-exported from `vitest/config` and `vite` isn't a direct devDep
// of this app.
interface ResolveIdPlugin {
  name: string;
  enforce: 'pre' | 'post';
  resolveId(source: string): string | null;
}

const sharedTypesSrc = path
  .resolve(__dirname, '../../packages/shared-types/src/index.ts')
  .split(path.sep)
  .join('/');

// Resolve transitive deps of `@vewport/design-engine` (fabric,
// uuid, …) out of pnpm's content-addressable store directly rather
// than through the symlinks under `packages/design-engine/node_modules/`.
// On Windows those symlinks' realpaths occasionally trip Node's ESM
// loader with EACCES; the store paths bypass the symlinks entirely.
// We pick the browser ESM build of each so jsdom-based tests can load
// them (matches `packages/design-engine/vitest.config.ts`'s `browser`
// resolve conditions).
const fabricSrc = path
  .resolve(__dirname, '../../node_modules/.pnpm/fabric@6.9.1/node_modules/fabric/dist/index.min.mjs')
  .split(path.sep)
  .join('/');
const uuidSrc = path
  .resolve(__dirname, '../../node_modules/.pnpm/uuid@9.0.1/node_modules/uuid/dist/esm-browser/index.js')
  .split(path.sep)
  .join('/');

// The `@vewport/*` workspace engine packages: vite no longer auto-resolves
// these via pnpm's nested symlinks (the @vewport scope rename left the
// app-level node_modules symlinks unreliable for vite's resolver), so we
// hard-point them at their compiled `dist/index.js`. Those dist files only
// re-export `@vewport/shared-types` + fabric/uuid, all aliased above, so the
// rewrite is self-contained. (Rebuild dists after editing package src — see
// the workspace-dist-rebuild note.)
const designEngineDist = path
  .resolve(__dirname, '../../packages/design-engine/dist/index.js')
  .split(path.sep)
  .join('/');
const animationEngineDist = path
  .resolve(__dirname, '../../packages/animation-engine/dist/index.js')
  .split(path.sep)
  .join('/');

// The compiled `dist/*.js` files of `@vewport/design-engine` (and
// other workspace packages) re-export from sibling workspace packages
// (e.g. `@vewport/shared-types`) and external packages (e.g.
// `fabric`) as bare specifiers. When vitest transforms those dist
// files from this app's perspective, Vite's resolver runs from the
// importer's directory but pnpm's nested `node_modules` symlinks for
// the design-engine's siblings/transitive deps can be `.ignored_*`
// (or the realpath EACCES on Windows). Vite's `resolve.alias` ALSO
// does not appear to fire for imports from outside this app's project
// root — so we use a `pre` plugin to hard-rewrite the bare specifiers
// to known-good on-disk paths. This guarantees the rewrite happens
// regardless of importer location.
const workspaceAliasPlugin: ResolveIdPlugin = {
  name: 'vewport-workspace-alias',
  enforce: 'pre',
  resolveId(source: string): string | null {
    if (source === '@vewport/shared-types') return sharedTypesSrc;
    if (source === '@vewport/design-engine') return designEngineDist;
    if (source === '@vewport/animation-engine') return animationEngineDist;
    if (source === 'fabric') return fabricSrc;
    if (source === 'uuid') return uuidSrc;
    return null;
  },
};

export default defineConfig({
  cacheDir: process.env.CODEX_RUN_TEMP ? path.join(process.env.CODEX_RUN_TEMP, 'web-vite') : undefined,
  plugins: [workspaceAliasPlugin],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // Session 8.1 Track A — alias hls.js to a local stub for vitest
      // so the dynamic `import('hls.js')` in
      // `app/(dashboard)/recordings/[id]/page.tsx` resolves cleanly
      // even though the web app intentionally does NOT depend on
      // hls.js directly (the renderer pulls it into the workspace
      // root; production builds hoist a shared async chunk).
      // Tests `vi.mock('hls.js', …)` to override the stub with a
      // real instrumentation surface; the alias just satisfies vite's
      // static resolver.
      'hls.js': path.resolve(__dirname, 'src/types/hls.test-stub.ts'),
    },
  },
  esbuild: {
    jsx: 'automatic',
  },
  test: {
    environment: 'jsdom',
    globals: false,
    include: [
      'src/**/__tests__/**/*.test.ts',
      'src/**/__tests__/**/*.test.tsx',
      'src/**/__tests__/**/*.spec.ts',
      'src/**/__tests__/**/*.spec.tsx',
    ],
    setupFiles: ['./vitest.setup.ts'],
  },
});
