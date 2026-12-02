#!/usr/bin/env node
/**
 * check-motion-mirror — the animation engine's easing table must equal the tokens.
 *
 * WHY THIS EXISTS
 * ---------------
 * `packages/animation-engine` is a dependency-free Web Animations API wrapper.
 * It cannot import `design/tokens/vewport.tokens.json`, so `runner.ts` holds a
 * hand-written `TOKEN_EASING` table mirroring the `foundation.motion.ease-*`
 * curves. A mirror maintained by a code comment is exactly the pattern ADR 188
 * was written to eliminate — a documented rule enforced by nothing.
 *
 * This is not hypothetical drift. Before ADR 189 the engine emitted the CSS
 * KEYWORDS `ease-out`/`ease-in-out`, which are cubic-bezier(0,0,0.58,1) and
 * (0.42,0,0.58,1) — different curves from the tokens' (0,0,0.2,1) and
 * (0.4,0,0.2,1). Player-rendered content and dashboard chrome therefore
 * decelerated differently while both claiming "ease-out", and nothing caught it.
 *
 * WHAT IT CHECKS
 *   1. Every `foundation.motion.ease-*` token has a matching entry in
 *      TOKEN_EASING, and the emitted string is byte-identical to the $value.
 *   2. No non-`linear` entry emits a bare CSS keyword — a keyword means someone
 *      reverted the reconciliation.
 *
 * ON FAILURE: update whichever side is stale, in the SAME change. The token
 * file is the source of truth; the engine table is the copy.
 *
 * Dependency-free Node ESM, matching its sibling gates — it must run with no
 * install step (during a broken-node_modules outage the design gates were the
 * only checks still runnable).
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TOKENS = resolve(REPO, 'design/tokens/vewport.tokens.json');
const RUNNER = resolve(REPO, 'packages/animation-engine/src/runner.ts');

/** CSS timing keywords that must never be emitted for a non-linear member. */
const BARE_KEYWORDS = new Set(['ease', 'ease-in', 'ease-out', 'ease-in-out']);

function fail(lines) {
  console.error('✗ check-motion-mirror: the animation engine has drifted from the motion tokens.\n');
  for (const l of lines) console.error(`  ${l}`);
  console.error(
    '\n  design/tokens/vewport.tokens.json is the source of truth; TOKEN_EASING in\n' +
      '  packages/animation-engine/src/runner.ts is the mirror. Update both together.',
  );
  process.exit(1);
}

if (!existsSync(TOKENS)) fail([`token file not found: ${TOKENS}`]);
if (!existsSync(RUNNER)) fail([`runner not found: ${RUNNER}`]);

// ── 1. Read the easing curves out of the DTCG token file ────────────────────
const motion = JSON.parse(readFileSync(TOKENS, 'utf8'))?.foundation?.motion;
if (!motion || typeof motion !== 'object') {
  fail(['foundation.motion is missing from the token file — the mirror has no source.']);
}

/** @type {Map<string, string>} token name (e.g. "ease-out") -> curve string */
const tokenCurves = new Map();
for (const [name, node] of Object.entries(motion)) {
  if (!name.startsWith('ease-')) continue; // durations are not mirrored here
  const value = node?.$value;
  if (typeof value === 'string') tokenCurves.set(name, value.trim());
}
if (tokenCurves.size === 0) {
  fail(['no foundation.motion.ease-* tokens found — did the token structure change?']);
}

// ── 2. Read the mirror table out of runner.ts ───────────────────────────────
// Matches:  'ease-out': 'cubic-bezier(0, 0, 0.2, 1)',   (quotes either style)
const src = readFileSync(RUNNER, 'utf8');
const tableMatch = src.match(/TOKEN_EASING[^=]*=\s*\{([\s\S]*?)\}\s*(?:as const)?\s*;/);
if (!tableMatch) {
  fail([
    'could not locate the TOKEN_EASING table in runner.ts.',
    'If it was renamed or restructured, update this gate in the same change —',
    'do not delete the gate to make it pass.',
  ]);
}

/** @type {Map<string, string>} union member -> emitted CSS string */
const emitted = new Map();
for (const line of tableMatch[1].split('\n')) {
  const m = line.match(/['"]?([a-z-]+)['"]?\s*:\s*['"]([^'"]+)['"]/i);
  if (m) emitted.set(m[1], m[2].trim());
}
if (emitted.size === 0) fail(['TOKEN_EASING was found but no entries could be parsed.']);

// ── 3. Compare ──────────────────────────────────────────────────────────────
const problems = [];
for (const [name, curve] of tokenCurves) {
  const got = emitted.get(name);
  if (got === undefined) {
    problems.push(`MISSING  ${name} — token defines "${curve}" but TOKEN_EASING has no entry.`);
  } else if (got !== curve) {
    problems.push(`DRIFT    ${name}\n             token:  ${curve}\n             engine: ${got}`);
  }
}
for (const [name, curve] of emitted) {
  if (name !== 'linear' && BARE_KEYWORDS.has(curve)) {
    problems.push(
      `KEYWORD  ${name} emits the bare CSS keyword "${curve}".\n` +
        `             That is a DIFFERENT curve from the token of the same name.`,
    );
  }
}

if (problems.length) fail(problems);

const pairs = [...tokenCurves.keys()].join(', ');
console.log(
  `✓ check-motion-mirror: animation-engine easing matches the motion tokens (${tokenCurves.size}: ${pairs}).`,
);
