/**
 * Regression guard for the in-app Help 404 (SA-18 / ST-13).
 *
 * `guides.ts` used to compute its content directory from `process.cwd()`:
 *
 *   const CONTENT_DIR = path.join(process.cwd(), 'src', 'content', 'user-guide');
 *
 * That only works when the process launches from `apps/web` (dev + tests). In a
 * Next.js standalone production image the server runs as `node apps/web/server.js`
 * from `/app`, so cwd is `/app` and the read throws → the route `notFound()`s →
 * the help page 404s in prod only.
 *
 * These tests pin the fixed behaviour: `readGuide` must resolve the markdown
 * regardless of the launch cwd. vitest runs specs in a worker pool where
 * `process.chdir()` is unsupported (ERR_WORKER_UNSUPPORTED_OPERATION), so we
 * simulate the standalone server's foreign cwd by STUBBING `process.cwd()` to an
 * unrelated temp dir (one with no `src/content/user-guide` beneath it). If the
 * resolver were still cwd-dependent the guide would fail to load; the module-
 * anchored resolver finds it anyway. Each case re-imports with a clean module
 * registry so the resolver's per-process memo doesn't leak a prior cwd.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), 'vewport-help-cwd-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.resetModules();
  await rm(tempDir, { recursive: true, force: true });
});

/**
 * Fresh-import guides with the process reporting a foreign cwd. The cwd stub is
 * installed AFTER import (the resolver reads cwd lazily inside readGuide, and
 * MODULE_DIR is derived from import.meta.url at module scope), so the foreign
 * cwd is in effect for the actual resolution.
 */
async function loadGuidesWithForeignCwd(): Promise<
  typeof import('@/content/user-guide/guides')
> {
  vi.resetModules();
  const mod = await import('@/content/user-guide/guides');
  vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
  return mod;
}

describe('readGuide is cwd-independent (standalone-safe)', () => {
  it('reads a known guide when cwd is NOT apps/web', async () => {
    const { readGuide } = await loadGuidesWithForeignCwd();

    const md = await readGuide('getting-started');
    expect(md).toBeTruthy();
    expect(md as string).toContain('# Getting started');
  });

  it('still returns null for an unknown slug from a foreign cwd', async () => {
    const { readGuide } = await loadGuidesWithForeignCwd();

    expect(await readGuide('definitely-not-a-guide')).toBeNull();
  });

  it('resolves the same content for every allowlisted slug from a foreign cwd', async () => {
    const { readGuide, GUIDE_SLUGS } = await loadGuidesWithForeignCwd();

    for (const slug of GUIDE_SLUGS) {
      const md = await readGuide(slug);
      expect(md, `guide "${slug}" should load from a non-apps/web cwd`).toBeTruthy();
    }
  });
});
