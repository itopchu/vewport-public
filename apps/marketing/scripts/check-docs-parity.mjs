#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * check-docs-parity.mjs
 *
 * Guards the public Docs content under
 * `apps/marketing/src/content/user-guide/<locale>/*.md`:
 *
 *   1. Completeness — every locale that has ANY guide must have ALL of them
 *      (the 11-slug allowlist). With `--strict`, EVERY locale must be complete
 *      (used as the final localization gate); without it, a locale with no
 *      files is allowed (the route falls back to English).
 *   2. Structural parity — for every present non-English file, its markdown
 *      structure (heading count + levels, table count + per-table columns,
 *      list-item count, link targets) must match the English source. Translated
 *      prose differs; STRUCTURE must not. Cross-doc link fragments may be
 *      dropped in non-English files (translated headings change the slug).
 *
 * Exit non-zero on any structural mismatch, on a partially-translated locale,
 * or (with --strict) on a missing locale.
 *
 * Usage:  node scripts/check-docs-parity.mjs [--strict]
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(__dirname, '..');
const CONTENT_DIR = join(APP_DIR, 'src', 'content', 'user-guide');

const STRICT = process.argv.includes('--strict');

// Keep in lockstep with src/content/user-guide/guides.ts GUIDE_SLUGS and
// src/lib/i18n/config.ts LOCALES.
const SLUGS = [
  'readme',
  'getting-started',
  'media-library',
  'designer-basics',
  'compositions',
  'playlists',
  'screens-and-pairing',
  'video-walls',
  'schedules',
  'sound-and-audio',
  'admin-guide',
];
const LOCALES = ['en', 'nl', 'de', 'fr', 'es', 'it', 'pt', 'pl', 'ru', 'tr'];

const fileFor = (slug) => (slug === 'readme' ? 'README.md' : `${slug}.md`);

/** A coarse structural fingerprint of a markdown doc. */
function fingerprint(src) {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let headings = 0;
  const headingLevels = [];
  let listItems = 0;
  let tables = 0;
  const tableCols = [];
  const linkTargets = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const h = /^(#{1,3})\s+/.exec(line);
    if (h) {
      headings += 1;
      headingLevels.push(h[1].length);
    }
    if (/^\s*(?:[-*]|\d+\.)\s+/.test(line)) listItems += 1;
    // A table is a pipe row immediately followed by a |---| separator.
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(lines[i + 1]) &&
      lines[i + 1].includes('|')
    ) {
      tables += 1;
      tableCols.push(line.split('|').filter((c) => c.trim().length > 0).length);
    }
  }

  // Link targets (the `(...)` part), with cross-doc fragments normalised away
  // so a non-English file may drop `#anchor` without tripping parity.
  const linkRe = /\[[^\]]*\]\(([^)]+)\)/g;
  let m;
  while ((m = linkRe.exec(src)) !== null) {
    linkTargets.push(m[1].replace(/(\.md)#[a-z0-9-]+$/i, '$1'));
  }

  return {
    headings,
    headingLevels: headingLevels.join(','),
    listItems,
    tables,
    tableCols: tableCols.join(','),
    linkTargets: linkTargets.sort().join('|'),
  };
}

const localeFiles = (locale) => {
  const dir = join(CONTENT_DIR, locale);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md'));
};

let errors = 0;
let warnings = 0;

// English is the reference; it must be complete.
const enFingerprints = {};
for (const slug of SLUGS) {
  const p = join(CONTENT_DIR, 'en', fileFor(slug));
  if (!existsSync(p)) {
    console.error(`✗ en is missing ${fileFor(slug)} — run docs:sync`);
    errors += 1;
    continue;
  }
  enFingerprints[slug] = fingerprint(readFileSync(p, 'utf8'));
}

for (const locale of LOCALES) {
  if (locale === 'en') continue;
  const present = new Set(localeFiles(locale).map((f) => f.toLowerCase()));
  const expected = SLUGS.map((s) => fileFor(s).toLowerCase());
  const have = expected.filter((f) => present.has(f));

  if (have.length === 0) {
    const msg = `· ${locale}: no translations yet (falls back to English)`;
    if (STRICT) {
      console.error('✗ ' + msg.replace('·', '') + ' — required under --strict');
      errors += 1;
    } else {
      console.log(msg);
      warnings += 1;
    }
    continue;
  }

  if (have.length !== expected.length) {
    const missing = expected.filter((f) => !present.has(f));
    console.error(
      `✗ ${locale}: partial translation — missing ${missing.join(', ')}`,
    );
    errors += 1;
  }

  for (const slug of SLUGS) {
    const p = join(CONTENT_DIR, locale, fileFor(slug));
    if (!existsSync(p)) continue;
    const fp = fingerprint(readFileSync(p, 'utf8'));
    const en = enFingerprints[slug];
    if (!en) continue;
    const diffs = [];
    if (fp.headings !== en.headings) diffs.push(`headings ${fp.headings}≠${en.headings}`);
    if (fp.headingLevels !== en.headingLevels) diffs.push('heading levels differ');
    if (fp.tables !== en.tables) diffs.push(`tables ${fp.tables}≠${en.tables}`);
    if (fp.tableCols !== en.tableCols) diffs.push(`table columns differ (${fp.tableCols} vs ${en.tableCols})`);
    if (fp.listItems !== en.listItems) diffs.push(`list items ${fp.listItems}≠${en.listItems}`);
    if (fp.linkTargets !== en.linkTargets) diffs.push('link targets differ');
    if (diffs.length > 0) {
      console.error(`✗ ${locale}/${fileFor(slug)}: ${diffs.join('; ')}`);
      errors += 1;
    }
  }
  if (have.length === expected.length) {
    console.log(`✓ ${locale}: 11/11 guides, structure matches English`);
  }
}

console.log('');
if (errors > 0) {
  console.error(`docs:check FAILED — ${errors} error(s), ${warnings} warning(s).`);
  process.exit(1);
}
console.log(`docs:check passed — ${warnings} locale(s) pending translation.`);
