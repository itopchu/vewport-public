#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * sync-user-guide.mjs
 *
 * Copy the canonical English USER-GUIDE markdown from the repo source of
 * truth (`docs/USER-GUIDE/*.md`) into the app bundles that ship it:
 *
 *   - apps/web/src/content/user-guide/*.md          (in-app /help viewer)
 *   - apps/marketing/src/content/user-guide/en/*.md (public /docs section)
 *
 * Why a committed copy and not a build step: the production Docker images
 * contain only the app directory, never the repo `docs/` tree, so the
 * guides must be physically present inside each app. This script keeps the
 * three locations honest from one source.
 *
 * NOT a build step. Run it manually after editing a guide and COMMIT the
 * result:  pnpm --filter @vewport/marketing docs:sync
 *
 * CI should re-run this and fail if the working tree changes (drift guard).
 *
 * The marketing app's NON-English locales live under
 * `apps/marketing/src/content/user-guide/<locale>/` and are NOT touched by
 * this script — they are translations, owned by the localization pipeline.
 *
 * Idempotent.
 *
 * Usage: node scripts/sync-user-guide.mjs
 */

import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
// scripts/ -> apps/marketing -> apps -> repo root
const REPO_ROOT = resolve(__dirname, '..', '..', '..');
const SOURCE_DIR = join(REPO_ROOT, 'docs', 'USER-GUIDE');

const TARGETS = [
  join(REPO_ROOT, 'apps', 'web', 'src', 'content', 'user-guide'),
  join(REPO_ROOT, 'apps', 'marketing', 'src', 'content', 'user-guide', 'en'),
];

function rel(p) {
  return p.replace(REPO_ROOT, '').replace(/\\/g, '/').replace(/^\//, '');
}

const mdFiles = readdirSync(SOURCE_DIR).filter((name) => name.endsWith('.md'));
if (mdFiles.length === 0) {
  console.error('No .md files found in ' + rel(SOURCE_DIR));
  process.exit(1);
}

let copied = 0;
for (const target of TARGETS) {
  mkdirSync(target, { recursive: true });
  console.log('-> ' + rel(target));
  for (const file of mdFiles) {
    copyFileSync(join(SOURCE_DIR, file), join(target, file));
    console.log('   ' + file);
    copied += 1;
  }
}

console.log(
  '\nSynced ' + mdFiles.length + ' guide(s) into ' + TARGETS.length + ' target(s) (' + copied + ' files).',
);
