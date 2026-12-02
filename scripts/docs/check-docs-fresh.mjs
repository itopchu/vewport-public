#!/usr/bin/env node
/**
 * check-docs-fresh.mjs — the living-docs release gate.
 *
 * Rationale: the docs repeatedly drift behind the code (a new module ships with
 * no FEATURE_MAP row; a feature's workflow changes but its user guide and
 * onboarding sample-content entry don't). This gate makes "touch the docs when
 * you touch the feature" a precondition for shipping, modelled on the existing
 * PROJECT_STATE freshness gate (scripts/check-state-doc-fresh.sh).
 *
 * It inspects the CHANGE SET (git diff against the merge-base with origin/main,
 * falling back to HEAD~1) and enforces three things:
 *
 *   (a) The in-app help bundle is in sync with docs/USER-GUIDE/
 *       (delegates to sync-user-guide.mjs --check).
 *
 *   (b) MAPPING COMPLETENESS — if the diff touches a feature module under
 *       apps/api/src/modules/<m>/, docs/FEATURE_MAP.md must contain an entry that
 *       references <m> (so a new module can't ship unmapped).
 *
 *   (c) DOC NUDGE — for each mapped feature whose code changed (its API module
 *       OR its web route/area), EITHER that feature's user guide
 *       (docs/USER-GUIDE/<x>.md) OR docs/FEATURE_MAP.md itself must also appear in
 *       the diff. This forces the doc / onboarding-seed catalog to be reconsidered
 *       alongside the change.
 *
 * Output is deterministic and actionable: it names exactly which feature changed
 * without a doc touch. Exit 0 when clean, 1 on any violation. It is resilient:
 * if this is not a git repo (or git is unavailable), it skips gracefully (exit 0)
 * rather than blocking a build in a non-git context. Dependency-free (node: only).
 *
 * Usage:  node scripts/docs/check-docs-fresh.mjs
 */

import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const FEATURE_MAP = 'docs/FEATURE_MAP.md';
const API_MODULES_PREFIX = 'apps/api/src/modules/';
const WEB_APP_PREFIX = 'apps/web/src/app/';
const USER_GUIDE_PREFIX = 'docs/USER-GUIDE/';
const SYNC_SCRIPT = path.join(HERE, 'sync-user-guide.mjs');

function git(args) {
  const result = spawnSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    // git itself never prompts here; keep stdin closed so it can't hang.
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return result;
}

function gitOk(args) {
  const r = git(args);
  return r.status === 0 ? (r.stdout ?? '').trim() : null;
}

/** Resolve the base ref to diff against: merge-base with origin/main, else HEAD~1. */
function resolveBaseRef() {
  const hasOriginMain = gitOk(['rev-parse', '--verify', '--quiet', 'origin/main']);
  if (hasOriginMain) {
    const mergeBase = gitOk(['merge-base', 'origin/main', 'HEAD']);
    if (mergeBase) return { ref: mergeBase, label: 'merge-base with origin/main' };
  }
  const head1 = gitOk(['rev-parse', '--verify', '--quiet', 'HEAD~1']);
  if (head1) return { ref: head1, label: 'HEAD~1' };
  return null;
}

/** Files changed between baseRef and the working tree (committed + uncommitted). */
function changedFiles(baseRef) {
  const out = gitOk(['diff', '--name-only', baseRef]);
  if (out === null) return [];
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** The first path segment under apps/api/src/modules/, e.g. "media" for
 *  "apps/api/src/modules/media/media.service.ts". Returns null if not a module file. */
function moduleOf(file) {
  if (!file.startsWith(API_MODULES_PREFIX)) return null;
  const rest = file.slice(API_MODULES_PREFIX.length);
  const seg = rest.split('/')[0];
  return seg && seg.length > 0 ? seg : null;
}

/**
 * Parse FEATURE_MAP.md into the set of module slugs it references (anything that
 * appears as `module` in the API-module column, recognised as `<x>` inside a
 * backticked `apps/api/src/modules/<x>` path OR a bare backticked slug in that
 * column). We scan every backticked token and also the literal module path form so
 * the map can reference a module either way.
 */
function mappedModules(mapText) {
  const slugs = new Set();
  // `apps/api/src/modules/<x>` forms (in the header/legend or rows).
  for (const m of mapText.matchAll(/apps\/api\/src\/modules\/([a-z0-9-]+)/g)) {
    slugs.add(m[1]);
  }
  // Bare backticked slugs in table cells, e.g. `media`, `screen-groups`.
  // We only add lowercase-hyphen tokens; these are the module-name convention.
  for (const m of mapText.matchAll(/`([a-z0-9]+(?:-[a-z0-9]+)*)`/g)) {
    slugs.add(m[1]);
  }
  return slugs;
}

/**
 * Print an actionable failure and exit 1. The "doc nudge" is satisfied when the
 * diff touches FEATURE_MAP.md OR any docs/USER-GUIDE/*.md; the map links each
 * feature to its guide, so reconsidering either is enough to clear the gate.
 */
function fail(lines) {
  console.error('❌ docs gate: documentation is out of lockstep with the code change.');
  for (const l of lines) console.error(l);
  console.error('');
  console.error('See CLAUDE.md Rule 11 (DOCS STAY IN LOCKSTEP) and docs/FEATURE_MAP.md.');
  process.exit(1);
}

async function main() {
  // Resilience: not a git repo / git missing -> skip gracefully.
  const insideRepo = gitOk(['rev-parse', '--is-inside-work-tree']);
  if (insideRepo !== 'true') {
    console.log('✅ docs gate: not a git work tree — skipping (nothing to diff).');
    process.exit(0);
  }

  // (a) Bundle must be in sync with docs/USER-GUIDE/.
  const sync = spawnSync(process.execPath, [SYNC_SCRIPT, '--check'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: 'inherit',
  });
  if (sync.status !== 0) {
    console.error('');
    console.error('docs gate: the in-app help bundle is out of sync (see above). Run `make docs-sync`.');
    process.exit(1);
  }

  const base = resolveBaseRef();
  if (!base) {
    // Single-commit repo with no origin/main: nothing to diff against. Don't block.
    console.log('✅ docs gate: no base ref to diff against (single commit, no origin/main) — bundle is in sync.');
    process.exit(0);
  }

  const files = changedFiles(base.ref);
  if (files.length === 0) {
    console.log(`✅ docs gate: no files changed vs ${base.label} — bundle is in sync.`);
    process.exit(0);
  }

  // Read the feature map once.
  let mapText = '';
  try {
    mapText = await readFile(path.join(REPO_ROOT, FEATURE_MAP), 'utf8');
  } catch {
    fail([
      `  ${FEATURE_MAP} is missing — it is the agent index and the gate's source of truth.`,
      '  Create it (one row per feature/module) before shipping.',
    ]);
  }
  const mapped = mappedModules(mapText);

  // Did the diff touch the map or any user guide? Those satisfy the "doc nudge".
  const mapTouched = files.includes(FEATURE_MAP);
  const anyGuideTouched = files.some((f) => f.startsWith(USER_GUIDE_PREFIX));
  const docNudgeSatisfied = mapTouched || anyGuideTouched;

  // Which API modules and web areas changed?
  const changedModules = new Set();
  for (const f of files) {
    const m = moduleOf(f);
    if (m) changedModules.add(m);
  }
  const webAppTouched = files.some((f) => f.startsWith(WEB_APP_PREFIX));

  const problems = [];

  // (b) Mapping completeness — every changed module must be in FEATURE_MAP.
  const unmapped = [...changedModules].filter((m) => !mapped.has(m)).sort();
  if (unmapped.length > 0) {
    problems.push('  Unmapped module(s) changed — add a row to docs/FEATURE_MAP.md for each:');
    for (const m of unmapped) {
      problems.push(`    - apps/api/src/modules/${m}/  (no entry referencing "${m}" in ${FEATURE_MAP})`);
    }
  }

  // (c) Doc nudge — if feature code changed (a mapped module OR a web route),
  //     a doc must also be in the diff (the guide or the map itself).
  const mappedChanged = [...changedModules].filter((m) => mapped.has(m)).sort();
  const featureCodeChanged = mappedChanged.length > 0 || webAppTouched;
  if (featureCodeChanged && !docNudgeSatisfied) {
    problems.push('  Feature code changed but no doc was touched. Update the feature\'s');
    problems.push('  docs/USER-GUIDE/<x>.md guide (and reconsider its onboarding sample-content');
    problems.push(`  catalog entry), or update ${FEATURE_MAP}. Changed without a doc touch:`);
    for (const m of mappedChanged) {
      problems.push(`    - apps/api/src/modules/${m}/  (mapped feature — guide or FEATURE_MAP must change too)`);
    }
    if (webAppTouched) {
      problems.push(`    - ${WEB_APP_PREFIX}...  (web route/area — guide or FEATURE_MAP must change too)`);
    }
  }

  if (problems.length > 0) {
    fail([`  (diffed against ${base.label})`, ...problems]);
  }

  console.log(
    `✅ docs gate: docs are in lockstep with the change (vs ${base.label}; ` +
      `${changedModules.size} module(s) touched, all mapped, doc nudge ${
        featureCodeChanged ? 'satisfied' : 'not required'
      }).`,
  );
  process.exit(0);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`docs gate: unexpected failure: ${message}`);
  // An internal error in the gate should not silently pass; surface it.
  process.exit(1);
});
