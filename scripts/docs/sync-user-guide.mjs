#!/usr/bin/env node
/**
 * sync-user-guide.mjs — copy the operator USER-GUIDE markdown into the web bundle.
 *
 * Source of truth:  docs/USER-GUIDE/*.md
 * Bundle copy:      apps/web/src/content/user-guide/*.md
 *
 * The in-app `/help` viewer reads markdown from the bundle copy (see
 * apps/web/src/content/user-guide/guides.ts), NOT from docs/. So the two
 * directories must stay byte-for-byte identical for every guide. This script is
 * the only sanctioned way to update the bundle copy — never hand-edit it.
 *
 * Modes:
 *   (default)   copy every docs/USER-GUIDE/*.md to the bundle, creating/overwriting.
 *   --check     copy nothing; exit 1 (listing drifted files) if any bundle copy
 *               differs from — or is missing relative to — its source. Used by the
 *               docs-fresh gate so a doc edit that wasn't synced fails the build.
 *
 * Dependency-free: node: built-ins only (no external packages).
 *
 * Filename casing: on disk the index guide is README.md (uppercase). The bundle
 * keeps the same filename, so a 1:1 copy is correct; no per-file remapping needed.
 */

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const SRC_DIR = path.join(REPO_ROOT, 'docs', 'USER-GUIDE');
const DEST_DIR = path.join(REPO_ROOT, 'apps', 'web', 'src', 'content', 'user-guide');

const CHECK = process.argv.includes('--check');

/** List the *.md filenames in a directory (non-recursive). Empty if it's absent. */
async function listMarkdown(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
      .map((e) => e.name)
      .sort();
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function readIfExists(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function run() {
  const sources = await listMarkdown(SRC_DIR);
  if (sources.length === 0) {
    console.error(`docs-sync: no markdown found under ${path.relative(REPO_ROOT, SRC_DIR)} — nothing to sync.`);
    // Nothing to do is not a failure; an empty source dir means the guides moved.
    process.exit(0);
  }

  if (CHECK) {
    const drifted = [];
    for (const name of sources) {
      const srcText = await readFile(path.join(SRC_DIR, name), 'utf8');
      const destText = await readIfExists(path.join(DEST_DIR, name));
      if (destText === null) {
        drifted.push(`${name} (missing in bundle)`);
      } else if (destText !== srcText) {
        drifted.push(`${name} (bundle differs from source)`);
      }
    }

    if (drifted.length > 0) {
      console.error('❌ docs-sync --check: the in-app help bundle has drifted from docs/USER-GUIDE/.');
      console.error('   The following bundle copies do not match their source:');
      for (const d of drifted) console.error(`     - apps/web/src/content/user-guide/${d}`);
      console.error('   Fix: edit the source under docs/USER-GUIDE/, then run `make docs-sync`.');
      process.exit(1);
    }

    console.log(`✅ docs-sync --check: bundle is in sync (${sources.length} guides).`);
    process.exit(0);
  }

  // Default mode: copy every source into the bundle.
  await mkdir(DEST_DIR, { recursive: true });
  let copied = 0;
  for (const name of sources) {
    const srcText = await readFile(path.join(SRC_DIR, name), 'utf8');
    const destPath = path.join(DEST_DIR, name);
    const destText = await readIfExists(destPath);
    if (destText !== srcText) {
      await writeFile(destPath, srcText, 'utf8');
      copied += 1;
      console.log(`  synced ${name}`);
    }
  }
  console.log(
    copied === 0
      ? `✅ docs-sync: bundle already up to date (${sources.length} guides).`
      : `✅ docs-sync: copied ${copied} of ${sources.length} guide(s) into the web bundle.`,
  );
  process.exit(0);
}

run().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`docs-sync: failed: ${message}`);
  process.exit(1);
});
