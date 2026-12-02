#!/usr/bin/env node
/**
 * build-tokens.mjs — generate the design-token custom-property blocks in
 * apps/web/src/styles/globals.css from design/tokens/vewport.tokens.json.
 *
 * The token JSON is the single source of truth for the app color system and
 * the mobile/foundation primitives. This script serializes it into the two
 * CSS rule blocks (:root dark default + the light-theme selector) inside the
 * GENERATED markers of globals.css. Everything outside the markers (Tailwind
 * directives, resets, scrollbars, reduced-motion) is left untouched.
 *
 * Node ESM, built-ins only (mirrors scripts/docs/*.mjs). No dependencies.
 *
 * Usage:
 *   node scripts/design/build-tokens.mjs              # write the region
 *   node scripts/design/build-tokens.mjs --check      # fail if globals.css drifted from tokens (CI gate)
 *   node scripts/design/build-tokens.mjs --fidelity <oldCssFile>
 *                                                     # assert every decl in <oldCssFile> survives unchanged
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const TOKENS_PATH = resolve(REPO, 'design/tokens/vewport.tokens.json');
const TARGET_PATH = resolve(REPO, 'apps/web/src/styles/globals.css');

const BEGIN = '/* >>> GENERATED design tokens — DO NOT EDIT BY HAND. Source: design/tokens/vewport.tokens.json — run `make tokens`. <<< */';
const END = '/* <<< END GENERATED design tokens >>> */';

const DARK_SELECTOR = ':root';
const LIGHT_SELECTOR = ":root[data-theme='light'],\n[data-theme='light'],\n.light";

/** Recursively emit `name: value;` lines for a token group, with sub-group $description comments. */
function emitGroup(node, lines) {
  for (const [key, val] of Object.entries(node)) {
    if (key.startsWith('$')) continue;
    if (val && typeof val === 'object' && '$value' in val) {
      const ext = (val.$extensions && val.$extensions.vewport) || {};
      const name = ext.var || `--${key}`;
      lines.push(`  ${name}: ${val.$value};`);
    } else if (val && typeof val === 'object') {
      if (val.$description) lines.push(`\n  /* ${val.$description} */`);
      emitGroup(val, lines);
    }
  }
}

function buildBlock(selector, groups) {
  const lines = [];
  for (const g of groups) {
    if (g.$description) lines.push(`  /* ${g.$description} */`);
    emitGroup(g, lines);
    lines.push('');
  }
  // drop a trailing blank line
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return `${selector} {\n${lines.join('\n')}\n}`;
}

function buildRegion(tokens) {
  const rootGroups = [];
  const lightGroups = [];
  for (const [key, val] of Object.entries(tokens)) {
    if (key.startsWith('$') || !val || typeof val !== 'object') continue;
    const sel = (val.$extensions && val.$extensions.vewport && val.$extensions.vewport.selector) || 'root';
    (sel === 'light' ? lightGroups : rootGroups).push(val);
  }
  return `${buildBlock(DARK_SELECTOR, rootGroups)}\n\n${buildBlock(LIGHT_SELECTOR, lightGroups)}`;
}

/** Parse a flat CSS rule block (no nested braces) opened by `opener`, returning {prop: normValue}. */
function flatDecls(css, opener) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const i = stripped.indexOf(opener);
  if (i < 0) return null;
  const start = i + opener.length;
  const end = stripped.indexOf('}', start);
  if (end < 0) return null;
  const body = stripped.slice(start, end);
  const map = {};
  for (const m of body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
    map[m[1].trim()] = m[2].replace(/\s+/g, ' ').trim();
  }
  return map;
}

const SELECTOR_OPENERS = [
  { label: ':root (dark)', opener: ':root {' },
  { label: 'light theme', opener: '.light {' },
];

function main() {
  const args = process.argv.slice(2);
  const tokens = JSON.parse(readFileSync(TOKENS_PATH, 'utf8'));
  const region = buildRegion(tokens);
  const generatedCss = `${BEGIN}\n${region}\n${END}`;

  if (args[0] === '--fidelity') {
    const oldPath = args[1];
    if (!oldPath) {
      console.error('build-tokens --fidelity requires a path to the original CSS file.');
      process.exit(2);
    }
    const oldCss = readFileSync(resolve(process.cwd(), oldPath), 'utf8');
    const problems = [];
    for (const { label, opener } of SELECTOR_OPENERS) {
      const oldMap = flatDecls(oldCss, opener);
      const newMap = flatDecls(generatedCss, opener);
      if (!oldMap) continue;
      if (!newMap) {
        problems.push(`generated output is missing the "${label}" block`);
        continue;
      }
      for (const [prop, value] of Object.entries(oldMap)) {
        if (!(prop in newMap)) problems.push(`${label}: "${prop}" present in original but missing from generated`);
        else if (newMap[prop] !== value) problems.push(`${label}: "${prop}" changed: "${value}" -> "${newMap[prop]}"`);
      }
    }
    if (problems.length) {
      console.error(`✗ Token fidelity FAILED — ${problems.length} declaration(s) would change:`);
      for (const p of problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log('✓ Token fidelity OK — every original declaration is reproduced unchanged (additions allowed).');
    return;
  }

  if (args[0] === '--check') {
    const current = readFileSync(TARGET_PATH, 'utf8');
    const problems = [];
    for (const { label, opener } of SELECTOR_OPENERS) {
      const cur = flatDecls(current, opener);
      const gen = flatDecls(generatedCss, opener);
      if (!cur) {
        problems.push(`globals.css is missing the "${label}" block`);
        continue;
      }
      const keys = new Set([...Object.keys(cur), ...Object.keys(gen)]);
      for (const k of keys) {
        if (cur[k] !== gen[k]) problems.push(`${label}: "${k}" — globals.css="${cur[k]}" vs tokens="${gen[k]}"`);
      }
    }
    if (problems.length) {
      console.error(`✗ globals.css has DRIFTED from design/tokens/vewport.tokens.json (${problems.length}):`);
      for (const p of problems) console.error(`  - ${p}`);
      console.error('  Run `make tokens` to regenerate, or edit the token source instead of globals.css.');
      process.exit(1);
    }
    console.log('✓ globals.css is in sync with design/tokens/vewport.tokens.json.');
    return;
  }

  // default: write the region into globals.css between the markers
  const css = readFileSync(TARGET_PATH, 'utf8');
  const b = css.indexOf(BEGIN);
  const e = css.indexOf(END);
  if (b < 0 || e < 0 || e < b) {
    console.error(`Could not find GENERATED markers in ${TARGET_PATH}.`);
    console.error('Add these two markers around the :root + light-theme blocks first:');
    console.error(`  ${BEGIN}`);
    console.error(`  ${END}`);
    process.exit(2);
  }
  const next = css.slice(0, b) + generatedCss + css.slice(e + END.length);
  if (next === css) {
    console.log('globals.css already up to date.');
    return;
  }
  writeFileSync(TARGET_PATH, next, 'utf8');
  console.log(`✓ Wrote generated token region to ${TARGET_PATH}.`);
}

main();
