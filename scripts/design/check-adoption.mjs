#!/usr/bin/env node
/**
 * check-adoption.mjs — the primitive-ADOPTION gate.
 *
 * Node ESM, built-ins only (mirrors scripts/design/check-conventions.mjs and
 * scripts/docs/*.mjs). No dependencies, no install step. Exit 0 clean, 1 on a
 * regression. Intended to sit next to `make design-check`.
 *
 * ─── WHY THIS EXISTS ────────────────────────────────────────────────────────
 * Vewport does not have a design-CAPABILITY problem. It has a RETENTION
 * problem: good primitives ship, then quietly stop being used, because nothing
 * detects it. A token that no rule references, a shared component that no page
 * imports, and a package that exports `{}` all render exactly zero pixels — but
 * they keep costing review attention, doc surface, and "which one do I use?"
 * decisions forever. The other design gates check that what we ship is CORRECT
 * (contrast, naming, token drift). This one checks that what we ship is USED.
 *
 * ─── WHAT IT CHECKS ─────────────────────────────────────────────────────────
 * (1) css-token           A `--custom-property` declared in
 *                         apps/web/src/styles/globals.css that nothing
 *                         references via `var(--x)`.
 * (2) shared-module       A file in apps/web/src/components/shared/ or
 *                         apps/web/src/hooks/ that no other file imports.
 * (3) shared-export       A named VALUE export of a shared module that is
 *                         imported by nobody (the module itself is used, this
 *                         one export is not).
 * (4) workspace-package   A `packages/*` workspace with zero importers.
 * (5) token-json-orphan   A token in design/tokens/vewport.tokens.json whose
 *                         emitted CSS var never lands in globals.css.
 *
 * Plus one ADVISORY, NEVER-FAILING section: cva() variant keys with no consumer
 * (see "STRETCH GOAL" below for why it cannot be a hard gate).
 *
 * ─── ADOPTED / TEST-ONLY / UNADOPTED ────────────────────────────────────────
 * Every item lands in exactly one of three states:
 *
 *   adopted    ≥1 consumer in non-test source. Never reported.
 *   test-only  Consumers exist, but every one of them is a test file. This is
 *              its OWN state and is gated like `unadopted`, because a component
 *              whose only proof of life is its own unit test is not adopted —
 *              it is a fixture. Reported separately so the distinction is
 *              visible rather than averaged away.
 *   unadopted  Zero consumers anywhere.
 *
 * ─── CSS TOKEN CHAINS (the deliberate design choice) ────────────────────────
 * globals.css is three layers deep: `--hue-brand` → `--brand-600` → `--accent`
 * → `--accent-primary` → tailwind.config.ts → a `bg-accent-primary` class. A
 * naive "is `var(--hue-brand)` used in a component?" check would flag the
 * entire primitive scale, which is nonsense.
 *
 * So a reference is classified by WHERE it occurs:
 *   • inside another custom-property's VALUE  → a DEFINITION edge (a link in a
 *     chain, not evidence of use)
 *   • anywhere else (a real CSS declaration, a .ts/.tsx string, the Tailwind
 *     config) → a DIRECT USE
 *
 * Adoption is then the transitive closure over definition edges, seeded ONLY by
 * direct uses. Concretely: a token is adopted iff some adopted token's
 * definition references it, or something outside the token layer references it.
 * A token whose only referrer is an unadopted token is therefore ALSO unadopted
 * — exactly as the brief requires. An unused token cannot launder its
 * dependencies into looking used.
 *
 * ─── CONSUMER SURFACES SCANNED ──────────────────────────────────────────────
 *   apps/web/src/**            (.ts .tsx .css)
 *   packages/<pkg>/src/**      (.ts .tsx .css)
 *   apps/web/tailwind.config.ts   ← REQUIRED. It is the indirection layer that
 *                                 turns `var(--bg-primary)` into the
 *                                 `bg-bg-primary` utility. Omitting it would
 *                                 falsely condemn most of the semantic layer.
 * Other apps (player, marketing, odoo) load their own stylesheets and are
 * deliberately out of scope — web's globals.css does not reach them.
 *
 * ─── THE BASELINE CONTRACT (read this before touching the JSON) ─────────────
 * The existing backlog is large and pre-dates this gate. Hard-failing on it
 * today would block every other workstream, so today's known-unadopted items
 * are recorded in `adoption-baseline.json` and do not fail the build. The
 * ratchet only ever turns one way:
 *
 *   • A NEWLY unadopted / test-only item (not in the baseline)  → FAIL.
 *   • A baselined item that GAINED a consumer                   → FAIL as
 *     STALE. Debt that got paid must leave the baseline; it may not sit there
 *     pretending to still be debt. Fix: `--update-baseline`.
 *   • A baselined item that no longer exists (deleted)          → FAIL as
 *     STALE. Same fix.
 *   • The baseline may NEVER GROW SILENTLY. `--update-baseline` PRUNES ONLY.
 *     If regenerating would ADD an entry it refuses and tells you to fix the
 *     item — accepting new debt is an explicit, loud act: `--accept-new`.
 *
 * ─── EXEMPTIONS (not the same thing as the baseline) ────────────────────────
 * The baseline is debt: "unused, should be fixed or deleted". An exemption is
 * intent: "deliberately has no consumer, and that is correct". Exemptions live
 * in `adoption-baseline.json` under `exempt` and REQUIRE a non-empty `reason`
 * — an exemption without a reason is a hard config failure, because a silently
 * skipped item is how this whole class of rot started. Exemptions are printed
 * on every run so they stay visible, and an exemption whose item has since
 * gained a consumer is reported (as a warning) so dead exemptions get cleaned.
 *
 * ─── STRETCH GOAL: cva variant keys — ADVISORY ONLY, BY DESIGN ──────────────
 * The brief asks about detecting e.g. SectionNav's unused `strip` variant. It
 * IS detectable, and this script reports it. It is NOT a hard gate, and that is
 * a deliberate call, not an omission. Static detection of a variant consumer is
 * unsound in three ways this codebase actually exhibits:
 *   • prop values are computed, not literal —
 *     `variant={armed ? 'danger' : 'ghost'}`, `variant={variant}` (a real
 *     pass-through in components/alerts/EmergencyBroadcastButton.tsx);
 *   • `variant` is a prop name shared by several cva components, so a literal
 *     found in a file that imports two of them cannot be attributed;
 *   • a doc comment containing `variant="rail"` reads identically to code.
 * The scan is therefore conservative — any non-literal pass marks the whole
 * variant group UNDECIDABLE and it is skipped rather than guessed at. A gate
 * with false positives is worse than no gate, because it trains people to
 * ignore it. Advisory findings never affect the exit code and are never
 * baselined.
 *
 * ─── KNOWN LIMITATION (deliberate, biased toward silence) ───────────────────
 * Comments are stripped from CSS but NOT from .ts/.tsx. A commented-out import
 * or a `var(--x)` inside a doc comment therefore counts as a consumer. That
 * direction is safe: it can only make the gate MISS a dead primitive, never
 * invent one. A JS comment stripper that mis-parses a regex literal could eat
 * real code and manufacture a false positive, which is the failure mode this
 * gate must not have.
 *
 * ─── USAGE ─────────────────────────────────────────────────────────────────
 *   node scripts/design/check-adoption.mjs                 run the gate
 *   node scripts/design/check-adoption.mjs --verbose       + baseline/advisory detail
 *   node scripts/design/check-adoption.mjs --json          machine-readable
 *   node scripts/design/check-adoption.mjs --update-baseline
 *                                                         prune fixed entries
 *   node scripts/design/check-adoption.mjs --update-baseline --accept-new
 *                                                         also accept NEW debt (loud)
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative, sep } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const BASELINE_PATH = resolve(HERE, 'adoption-baseline.json');

const ARGS = new Set(process.argv.slice(2));
const OPT = {
  update: ARGS.has('--update-baseline'),
  acceptNew: ARGS.has('--accept-new'),
  verbose: ARGS.has('--verbose') || ARGS.has('--all'),
  json: ARGS.has('--json'),
  help: ARGS.has('--help') || ARGS.has('-h'),
};

if (OPT.help) {
  console.log(
    [
      'check-adoption — primitive-adoption gate (unused tokens / shared exports / packages).',
      '',
      '  (no flags)                     run the gate; exit 1 on a NEW unadopted item or a STALE baseline entry',
      '  --verbose | --all              also print the accepted baseline and the advisory cva scan',
      '  --json                         machine-readable report on stdout',
      '  --update-baseline              PRUNE fixed/vanished entries; refuses to add new debt',
      '  --update-baseline --accept-new also record newly-unadopted items (prints what it accepted)',
      '',
      `  baseline + exemptions: ${relative(REPO, BASELINE_PATH).split(sep).join('/')}`,
    ].join('\n'),
  );
  process.exit(0);
}

// ── shared fs helpers ───────────────────────────────────────────────────────
const SKIP_DIRS = new Set([
  'node_modules',
  '.next',
  'dist',
  'build',
  '.turbo',
  'coverage',
  'out',
  '.git',
  'generated',
]);

function walk(dir, onFile) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = resolve(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, onFile);
    } else if (e.isFile()) {
      onFile(full);
    }
  }
}

const rel = (p) => relative(REPO, p).split(sep).join('/');

const isTestPath = (p) =>
  p.includes('/__tests__/') ||
  p.includes('/__mocks__/') ||
  /\.(test|spec)\.(ts|tsx|js|jsx)$/.test(p) ||
  p.includes('/e2e/') ||
  p.endsWith('/test-utils.tsx') ||
  p.endsWith('/test-utils.ts');

/** CSS has exactly one comment form; stripping it is unambiguous. Offsets are
 *  preserved (comment bytes become spaces) so reported line numbers stay true. */
function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

// ── collect the consumer corpus ─────────────────────────────────────────────
/** @type {{ path: string, rel: string, text: string, test: boolean }[]} */
const CORPUS = [];
const CODE_EXT = /\.(ts|tsx|css)$/;

function addFile(full) {
  const r = rel(full);
  if (!CODE_EXT.test(r) || r.endsWith('.d.ts')) return;
  let text;
  try {
    text = readFileSync(full, 'utf8');
  } catch {
    return;
  }
  CORPUS.push({ path: full, rel: r, text, test: isTestPath(r) });
}

walk(resolve(REPO, 'apps/web/src'), addFile);
const PACKAGES_DIR = resolve(REPO, 'packages');
const PACKAGE_DIRS = existsSync(PACKAGES_DIR)
  ? readdirSync(PACKAGES_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name))
      .map((e) => resolve(PACKAGES_DIR, e.name))
  : [];
for (const p of PACKAGE_DIRS) walk(resolve(p, 'src'), addFile);
// The Tailwind config is a first-class token consumer: it is what turns
// `var(--bg-primary)` into a utility class. Not optional.
const TAILWIND_CONFIG = resolve(REPO, 'apps/web/tailwind.config.ts');
if (existsSync(TAILWIND_CONFIG)) {
  CORPUS.push({
    path: TAILWIND_CONFIG,
    rel: rel(TAILWIND_CONFIG),
    text: readFileSync(TAILWIND_CONFIG, 'utf8'),
    test: false,
  });
}

const byRel = new Map(CORPUS.map((f) => [f.rel, f]));

// ── findings model ──────────────────────────────────────────────────────────
/** @type {{ id: string, category: string, status: 'unadopted'|'test-only', where: string, detail: string }[]} */
const findings = [];
/** ids of every item the scan could see, in any status — used to detect stale baseline rows. */
const knownIds = new Set();
/** ids that are currently ADOPTED — used to detect baseline rows that got fixed. */
const adoptedIds = new Set();

function record(category, id, status, where, detail) {
  const full = `${category}:${id}`;
  knownIds.add(full);
  if (status === 'adopted') {
    adoptedIds.add(full);
    return;
  }
  findings.push({ id: full, category, status, where, detail });
}

// ════════════════════════════════════════════════════════════════════════════
// (1) CSS custom properties
// ════════════════════════════════════════════════════════════════════════════
const GLOBALS_REL = 'apps/web/src/styles/globals.css';
const GLOBALS_PATH = resolve(REPO, GLOBALS_REL);
/** token name -> { firstLine, refs: Set<string> } (refs = tokens named in its VALUE) */
const declared = new Map();
/** token name -> { direct: [{file,line}] } */
const directUses = new Map();
const noteDirect = (name, file, line) => {
  if (!directUses.has(name)) directUses.set(name, []);
  directUses.get(name).push({ file, line });
};

if (existsSync(GLOBALS_PATH)) {
  const raw = readFileSync(GLOBALS_PATH, 'utf8');
  const css = stripCssComments(raw);

  // A declaration is `--name: <value>;` — `[^;{}]` cannot cross a rule
  // boundary, so a value may span lines but never leaks into the next rule.
  const DECL = /(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]*);/g;
  /** @type {{name:string,start:number,end:number}[]} */
  const declRanges = [];
  let d;
  while ((d = DECL.exec(css))) {
    const name = d[1];
    const valueStart = d.index + d[0].indexOf(d[2], d[1].length);
    const valueEnd = valueStart + d[2].length;
    declRanges.push({ name, start: valueStart, end: valueEnd });
    if (!declared.has(name)) declared.set(name, { firstLine: lineAt(css, d.index), refs: new Set() });
  }

  const VARREF = /var\(\s*(--[A-Za-z0-9_-]+)/g;
  let m;
  while ((m = VARREF.exec(css))) {
    const name = m[1];
    const owner = declRanges.find((r) => m.index >= r.start && m.index < r.end);
    if (owner) {
      // definition edge: `--surface-1: var(--neutral-900)` links 1 → 900
      if (declared.has(owner.name)) declared.get(owner.name).refs.add(name);
    } else {
      // a real CSS rule, e.g. `* { border-color: var(--border-default) }`
      noteDirect(name, GLOBALS_REL, lineAt(css, m.index));
    }
  }
}

// direct uses from every other consumer surface
for (const f of CORPUS) {
  if (f.rel === GLOBALS_REL) continue;
  if (!f.text.includes('var(--')) continue;
  const VARREF = /var\(\s*(--[A-Za-z0-9_-]+)/g;
  let m;
  while ((m = VARREF.exec(f.text))) {
    if (!declared.has(m[1])) continue; // defined elsewhere (e.g. --font-sans from next/font)
    noteDirect(m[1], f.rel, lineAt(f.text, m.index));
  }
}

/** transitive closure over definition edges from a seed set */
function closeOver(seeds) {
  const out = new Set(seeds);
  const stack = [...seeds];
  while (stack.length) {
    const t = stack.pop();
    const def = declared.get(t);
    if (!def) continue;
    for (const r of def.refs) {
      if (!out.has(r)) {
        out.add(r);
        stack.push(r);
      }
    }
  }
  return out;
}

const seedAdopted = [];
const seedTestOnly = [];
for (const [name, uses] of directUses) {
  if (!declared.has(name)) continue;
  if (uses.some((u) => !isTestPath(u.file))) seedAdopted.push(name);
  else seedTestOnly.push(name);
}
const cssAdopted = closeOver(seedAdopted);
const cssTestOnly = closeOver(seedTestOnly.filter((n) => !cssAdopted.has(n)));

for (const [name, def] of declared) {
  const status = cssAdopted.has(name) ? 'adopted' : cssTestOnly.has(name) ? 'test-only' : 'unadopted';
  const n = (directUses.get(name) ?? []).length;
  record(
    'css-token',
    name,
    status,
    `${GLOBALS_REL}:${def.firstLine}`,
    status === 'test-only'
      ? `${n} reference(s), all in tests`
      : 'declared, never referenced via var() by any rule, component or the Tailwind config',
  );
}

// ════════════════════════════════════════════════════════════════════════════
// (5) tokens JSON → CSS emission (a token that never even reaches the stylesheet)
// ════════════════════════════════════════════════════════════════════════════
const TOKENS_REL = 'design/tokens/vewport.tokens.json';
const TOKENS_PATH = resolve(REPO, TOKENS_REL);
if (existsSync(TOKENS_PATH)) {
  let json = null;
  try {
    json = JSON.parse(readFileSync(TOKENS_PATH, 'utf8'));
  } catch (err) {
    console.error(`✗ check-adoption: could not parse ${TOKENS_REL} — ${String(err)}`);
    process.exit(1);
  }
  // Mirrors emitGroup() in build-tokens.mjs: `$extensions.vewport.var` wins,
  // otherwise the leaf key becomes `--<key>`.
  const walkTokens = (node) => {
    for (const [key, val] of Object.entries(node)) {
      if (key.startsWith('$') || !val || typeof val !== 'object') continue;
      if ('$value' in val) {
        const ext = (val.$extensions && val.$extensions.vewport) || {};
        const varName = ext.var || `--${key}`;
        // Some entries emit a PLAIN CSS declaration rather than a custom
        // property (e.g. `color-scheme: dark`, flagged `plain: true` in the
        // token source). Those have no `var()` surface, so adoption is not a
        // meaningful question for them.
        if (ext.plain || !varName.startsWith('--')) continue;
        record(
          'token-json-orphan',
          varName,
          declared.has(varName) ? 'adopted' : 'unadopted',
          TOKENS_REL,
          'present in the token source but never emitted into globals.css — run `make tokens`',
        );
      } else {
        walkTokens(val);
      }
    }
  };
  walkTokens(json);
}

// ════════════════════════════════════════════════════════════════════════════
// (2)+(3) shared modules and their exports
// ════════════════════════════════════════════════════════════════════════════
const TARGET_ROOTS = ['apps/web/src/components/shared', 'apps/web/src/hooks'];
const targets = CORPUS.filter(
  (f) => TARGET_ROOTS.some((r) => f.rel.startsWith(`${r}/`)) && /\.(ts|tsx)$/.test(f.rel) && !f.test,
);

/** resolve an import specifier to a file in the corpus, or null */
function resolveSpec(spec, fromRel) {
  let base;
  if (spec.startsWith('@/')) base = `apps/web/src/${spec.slice(2)}`;
  else if (spec.startsWith('.')) {
    const dir = fromRel.split('/').slice(0, -1);
    const parts = spec.split('/');
    for (const p of parts) {
      if (p === '.' || p === '') continue;
      if (p === '..') dir.pop();
      else dir.push(p);
    }
    base = dir.join('/');
  } else return null;
  base = base.replace(/\.(ts|tsx|js|jsx)$/, '');
  for (const cand of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`, base]) {
    if (byRel.has(cand)) return cand;
  }
  return null;
}

/** parse the named bindings out of an import clause, e.g. `Foo, { A, B as C }` */
function parseClause(rawClause) {
  const clause = rawClause.replace(/^\s*type\s+/, ''); // `import type { X } from …`
  const names = new Set();
  let namespace = false;
  const braced = clause.match(/\{([\s\S]*)\}/);
  const head = clause.replace(/\{[\s\S]*\}/, '').trim();
  for (const part of head.split(',')) {
    const t = part.trim();
    if (!t) continue;
    if (/^\*\s+as\s+\w+$/.test(t)) namespace = true;
    else if (/^[A-Za-z_$][\w$]*$/.test(t)) names.add('default');
  }
  if (braced) {
    for (const part of braced[1].split(',')) {
      const t = part.trim().replace(/^type\s+/, '');
      if (!t) continue;
      const asMatch = t.match(/^([A-Za-z_$][\w$]*)\s+as\s+/);
      const name = asMatch ? asMatch[1] : t.match(/^[A-Za-z_$][\w$]*/)?.[0];
      if (name) names.add(name === 'default' ? 'default' : name);
    }
  }
  return { names, namespace };
}

/** targetRel -> { importers: Map<importerRel, {names:Set, namespace:boolean}> } */
const importGraph = new Map(targets.map((t) => [t.rel, new Map()]));

// `[^;]` keeps a clause from leaking across a statement boundary (a side-effect
// `import './x';` must not swallow the next statement's `from '…'`).
const IMPORT_RE = /import\s+([^;]{0,400}?)\s*from\s*['"]([^'"]+)['"]/g;
const EXPORT_FROM_RE = /export\s+(?:type\s+)?(\{[\s\S]{0,400}?\}|\*(?:\s+as\s+\w+)?)\s*from\s*['"]([^'"]+)['"]/g;
const BARE_IMPORT_RE = /import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;

for (const f of CORPUS) {
  if (!/\.(ts|tsx)$/.test(f.rel)) continue;
  const link = (spec, clause) => {
    const target = resolveSpec(spec, f.rel);
    if (!target || target === f.rel || !importGraph.has(target)) return;
    const map = importGraph.get(target);
    if (!map.has(f.rel)) map.set(f.rel, { names: new Set(), namespace: false });
    const entry = map.get(f.rel);
    if (clause === null) {
      entry.namespace = true; // side-effect / dynamic import: consumer unknown
      return;
    }
    const { names, namespace } = parseClause(clause);
    for (const n of names) entry.names.add(n);
    if (namespace) entry.namespace = true;
  };

  let m;
  IMPORT_RE.lastIndex = 0;
  while ((m = IMPORT_RE.exec(f.text))) link(m[2], m[1]);
  EXPORT_FROM_RE.lastIndex = 0;
  while ((m = EXPORT_FROM_RE.exec(f.text))) link(m[2], m[1].startsWith('*') ? null : m[1]);
  BARE_IMPORT_RE.lastIndex = 0;
  while ((m = BARE_IMPORT_RE.exec(f.text))) link(m[1] ?? m[2], null);
}

/** named exports of a module, split into value exports (gated) and type exports (advisory) */
function parseExports(text) {
  const values = new Set();
  const types = new Set();
  let m;
  const DECL_EXPORT =
    /export\s+(?:declare\s+)?(async\s+)?(function\*?|const|let|var|class|enum|interface|type)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = DECL_EXPORT.exec(text))) {
    if (m[2] === 'interface' || m[2] === 'type') types.add(m[3]);
    else values.add(m[3]);
  }
  // `export { A }` vs `export type { A }` vs `export { type A }` — a type-only
  // re-export is NOT a value export and is never gated (see the note above).
  const LIST_EXPORT = /export\s+(type\s+)?\{([^}]*)\}(?!\s*from)/g;
  while ((m = LIST_EXPORT.exec(text))) {
    const listIsTypeOnly = Boolean(m[1]);
    for (const part of m[2].split(',')) {
      const raw = part.trim();
      if (!raw) continue;
      const partIsType = /^type\s+/.test(raw);
      const t = raw.replace(/^type\s+/, '');
      const asMatch = t.match(/\s+as\s+([A-Za-z_$][\w$]*)$/);
      const name = asMatch ? asMatch[1] : t.match(/^[A-Za-z_$][\w$]*/)?.[0];
      if (!name) continue;
      if (listIsTypeOnly || partIsType) types.add(name);
      else values.add(name);
    }
  }
  if (/export\s+default\s/.test(text)) values.add('default');
  return { values, types };
}

for (const t of targets) {
  const importers = importGraph.get(t.rel);
  const ownTests = [...importers.keys()].filter((r) => isTestPath(r));
  const real = [...importers.keys()].filter((r) => !isTestPath(r));

  const moduleStatus = real.length > 0 ? 'adopted' : ownTests.length > 0 ? 'test-only' : 'unadopted';
  record(
    'shared-module',
    t.rel,
    moduleStatus,
    t.rel,
    moduleStatus === 'test-only'
      ? `imported only by its own test(s): ${ownTests.join(', ')}`
      : 'no file in apps/web/src or packages/*/src imports this module',
  );
  if (moduleStatus !== 'adopted') continue; // dead module: don't also spam per-export rows

  // Export-level analysis. A namespace import (`import * as X`) hides which
  // export is used, so the module is skipped rather than guessed at.
  if ([...importers.values()].some((v) => v.namespace)) continue;
  const { values } = parseExports(t.text);
  for (const name of values) {
    const users = [...importers.entries()].filter(([, v]) => v.names.has(name));
    const realUsers = users.filter(([r]) => !isTestPath(r));
    const status = realUsers.length > 0 ? 'adopted' : users.length > 0 ? 'test-only' : 'unadopted';
    record(
      'shared-export',
      `${t.rel}#${name}`,
      status,
      t.rel,
      status === 'test-only'
        ? `exported, imported only by tests: ${users.map(([r]) => r).join(', ')}`
        : 'exported but imported by nobody (the module itself IS used — this export is not)',
    );
  }
}

// ════════════════════════════════════════════════════════════════════════════
// (4) workspace packages
// ════════════════════════════════════════════════════════════════════════════
for (const dir of PACKAGE_DIRS) {
  const pkgJson = resolve(dir, 'package.json');
  if (!existsSync(pkgJson)) continue;
  let name;
  try {
    name = JSON.parse(readFileSync(pkgJson, 'utf8')).name;
  } catch {
    continue;
  }
  if (!name) continue;
  const ownPrefix = `${rel(dir)}/`;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // only count an actual module specifier, not a prose mention in a doc comment
  const SPEC_RE = new RegExp(`(?:from|import\\()\\s*['"]${escaped}(?:/[^'"]*)?['"]`);
  const users = [];
  for (const f of CORPUS) {
    if (f.rel.startsWith(ownPrefix)) continue;
    if (!/\.(ts|tsx)$/.test(f.rel)) continue;
    if (SPEC_RE.test(f.text)) users.push(f.rel);
  }
  const real = users.filter((r) => !isTestPath(r));
  const status = real.length > 0 ? 'adopted' : users.length > 0 ? 'test-only' : 'unadopted';
  record(
    'workspace-package',
    name,
    status,
    `${rel(dir)}/package.json`,
    status === 'test-only'
      ? `imported only by tests: ${users.join(', ')}`
      : 'no app or package imports this workspace',
  );
}

// ════════════════════════════════════════════════════════════════════════════
// ADVISORY: cva variant keys (never affects the exit code — see header)
// ════════════════════════════════════════════════════════════════════════════
/**
 * Blank out JS comments, preserving byte offsets and newlines. ADVISORY SCOPE
 * ONLY — the gated checks deliberately do NOT use this (see the header's
 * "KNOWN LIMITATION"). It is required here because cva blocks in this repo are
 * wrapped in long prose comments, and brace/paren counting over prose produces
 * garbage keys ("port" out of "supports", "fix" out of "prefix"). Residual
 * risk: a regex literal containing `//` would be mis-read — contained, because
 * nothing this function feeds can change the exit code.
 */
function stripCodeComments(text) {
  const out = text.split('');
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      continue;
    }
    if (c === '/' && text[i - 1] !== '\\' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      const block = text[i + 1] === '*';
      const end = block ? text.indexOf('*/', i + 2) : text.indexOf('\n', i);
      const stop = end === -1 ? text.length : block ? end + 2 : end;
      for (let j = i; j < stop; j++) if (out[j] !== '\n') out[j] = ' ';
      i = stop - 1;
    }
  }
  return out.join('');
}

/** quote-aware brace matcher; returns the slice between `open` and its partner */
function matchBraces(text, openIdx) {
  if (openIdx < 0 || text[openIdx] !== '{') return null;
  let depth = 0;
  let quote = null;
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return { body: text.slice(openIdx + 1, i), end: i };
    }
  }
  return null;
}

/** top-level `key:` names inside an object literal body */
function topLevelKeys(body) {
  const keys = [];
  let depth = 0;
  let quote = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      continue;
    }
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth--;
    else if (depth === 0) {
      const m = /^(?:([A-Za-z_$][\w$]*)|'([^']+)'|"([^"]+)")\s*:/.exec(body.slice(i));
      if (m && (i === 0 || /[\s,{]/.test(body[i - 1]))) {
        keys.push({ name: m[1] ?? m[2] ?? m[3], at: i });
        i += m[0].length - 1;
      }
    }
  }
  return keys;
}

const advisory = [];
const advisorySeen = new Set();
for (const target of targets) {
  if (!target.text.includes('cva(')) continue;
  const importers = [...(importGraph.get(target.rel)?.keys() ?? [])].filter((r) => !isTestPath(r));
  const consumerText = importers.map((r) => stripCodeComments(byRel.get(r)?.text ?? '')).join('\n');
  const t = { rel: target.rel, text: stripCodeComments(target.text) };

  // `defaultVariants` values are implicitly consumed by every caller that omits the prop
  const defaults = new Set();
  for (const dm of t.text.matchAll(/defaultVariants\s*:/g)) {
    const db = matchBraces(t.text, t.text.indexOf('{', dm.index));
    if (db) for (const m of db.body.matchAll(/:\s*['"]([^'"]+)['"]/g)) defaults.add(m[1]);
  }

  // every `variants:` block in the file (a file may declare more than one cva)
  for (const vm of t.text.matchAll(/(?:^|[^A-Za-z_$])variants\s*:/g)) {
    const block = matchBraces(t.text, t.text.indexOf('{', vm.index));
    if (!block) continue;
    for (const group of topLevelKeys(block.body)) {
      const gBlock = matchBraces(block.body, block.body.indexOf('{', group.at));
      if (!gBlock) continue;
      const dynamic = new RegExp(`${group.name}\\s*=\\s*\\{(?!\\s*['"\`])`).test(consumerText);
      for (const key of topLevelKeys(gBlock.body)) {
        if (key.name === 'true' || key.name === 'false') continue; // boolean group: always dynamic
        if (defaults.has(key.name)) continue;
        const literal = new RegExp(
          `${group.name}\\s*(?:=\\s*(?:["']${key.name}["']|\\{\\s*['"\`]${key.name}['"\`])|:\\s*['"\`]${key.name}['"\`])`,
        ).test(consumerText);
        if (literal) continue;
        const id = `cva-variant:${t.rel}#${group.name}:${key.name}`;
        if (advisorySeen.has(id)) continue; // one file may declare the same key in several cva blocks
        advisorySeen.add(id);
        advisory.push({
          id,
          undecidable: dynamic || importers.length === 0,
          where: t.rel,
          detail: dynamic
            ? `no literal consumer found, BUT an importer passes \`${group.name}={…}\` non-literally — UNDECIDABLE, not a finding`
            : importers.length === 0
              ? 'the module itself has no importer — the variant question is moot'
              : `no importer passes ${group.name}="${key.name}"; every importer passes this prop as a literal`,
        });
      }
    }
  }
}

// ════════════════════════════════════════════════════════════════════════════
// baseline + exemptions
// ════════════════════════════════════════════════════════════════════════════
const EMPTY_BASELINE = {
  $comment:
    'Adoption debt accepted at the time this gate landed. See the header of check-adoption.mjs. ' +
    'Regenerate with `node scripts/design/check-adoption.mjs --update-baseline` (prunes only). ' +
    '`exempt` is NOT debt — it is intent, and every entry needs a reason.',
  exempt: [],
  baseline: {},
};

let store = EMPTY_BASELINE;
if (existsSync(BASELINE_PATH)) {
  try {
    store = { ...EMPTY_BASELINE, ...JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) };
  } catch (err) {
    console.error(`✗ check-adoption: ${rel(BASELINE_PATH)} is not valid JSON — ${String(err)}`);
    process.exit(1);
  }
} else if (!OPT.update) {
  console.error(
    `✗ check-adoption: no baseline at ${rel(BASELINE_PATH)}.\n` +
      '  Create it once with:  node scripts/design/check-adoption.mjs --update-baseline --accept-new',
  );
  process.exit(1);
}

// exemptions must carry a reason — a silently-skipped item is the disease
const configErrors = [];
const exemptById = new Map();
for (const e of store.exempt ?? []) {
  if (!e || typeof e.id !== 'string' || !e.id.trim()) {
    configErrors.push(`exempt entry without an "id": ${JSON.stringify(e)}`);
    continue;
  }
  if (typeof e.reason !== 'string' || !e.reason.trim()) {
    configErrors.push(`exempt entry "${e.id}" has no "reason" — exemptions must be justified in writing`);
    continue;
  }
  exemptById.set(e.id, e.reason.trim());
}

const baseline = store.baseline ?? {};
const findingById = new Map(findings.map((f) => [f.id, f]));

const newFindings = [];
const acceptedFindings = [];
for (const f of findings) {
  if (exemptById.has(f.id)) continue;
  if (Object.prototype.hasOwnProperty.call(baseline, f.id)) {
    if (baseline[f.id] !== f.status) {
      newFindings.push({ ...f, detail: `${f.detail} (baselined as "${baseline[f.id]}", now "${f.status}")` });
    } else acceptedFindings.push(f);
    continue;
  }
  newFindings.push(f);
}

const staleFixed = [];
const staleGone = [];
for (const id of Object.keys(baseline)) {
  if (findingById.has(id)) continue;
  if (adoptedIds.has(id)) staleFixed.push(id);
  else if (!knownIds.has(id)) staleGone.push(id);
}
const deadExemptions = [...exemptById.keys()].filter((id) => adoptedIds.has(id));
const unknownExemptions = [...exemptById.keys()].filter((id) => !knownIds.has(id));

// ── --update-baseline ───────────────────────────────────────────────────────
if (OPT.update) {
  if (configErrors.length) {
    console.error('✗ check-adoption: fix the baseline config first:');
    for (const c of configErrors) console.error(`  - ${c}`);
    process.exit(1);
  }
  if (newFindings.length && !OPT.acceptNew) {
    console.error(
      `✗ check-adoption --update-baseline: refusing to GROW the baseline by ${newFindings.length} entr(ies).\n` +
        '  The baseline may never grow silently. Either give these a consumer / delete them,\n' +
        '  declare them exempt with a reason, or accept the debt explicitly:\n' +
        '      node scripts/design/check-adoption.mjs --update-baseline --accept-new\n',
    );
    for (const f of newFindings) console.error(`  + ${f.status.padEnd(9)} ${f.id}`);
    process.exit(1);
  }
  const next = {};
  for (const f of findings) {
    if (exemptById.has(f.id)) continue;
    next[f.id] = f.status;
  }
  const sorted = {};
  for (const k of Object.keys(next).sort()) sorted[k] = next[k];
  const out = {
    $comment: store.$comment ?? EMPTY_BASELINE.$comment,
    exempt: (store.exempt ?? []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id))),
    baseline: sorted,
  };
  writeFileSync(BASELINE_PATH, `${JSON.stringify(out, null, 2)}\n`, 'utf8');

  const removed = [...staleFixed, ...staleGone];
  console.log(`✓ check-adoption: baseline written — ${Object.keys(sorted).length} accepted item(s).`);
  if (removed.length) {
    console.log(`  pruned ${removed.length} entr(ies) that are no longer debt:`);
    for (const id of staleFixed) console.log(`    - ${id}  (now ADOPTED)`);
    for (const id of staleGone) console.log(`    - ${id}  (no longer exists)`);
  }
  if (newFindings.length) {
    console.log(`  ACCEPTED ${newFindings.length} NEW unadopted item(s) as debt:`);
    for (const f of newFindings) console.log(`    + ${f.status.padEnd(9)} ${f.id}`);
  }
  process.exit(0);
}

// ── report ──────────────────────────────────────────────────────────────────
const CATEGORY_LABEL = {
  'css-token': 'CSS custom properties (globals.css) with no var() consumer',
  'shared-module': 'shared modules with no importer',
  'shared-export': 'shared exports with no importer',
  'workspace-package': 'workspace packages with no importer',
  'token-json-orphan': 'tokens in the source JSON never emitted to globals.css',
};

if (OPT.json) {
  console.log(
    JSON.stringify(
      {
        ok: configErrors.length + newFindings.length + staleFixed.length + staleGone.length === 0,
        newFindings,
        staleFixed,
        staleGone,
        acceptedCount: acceptedFindings.length,
        exempt: [...exemptById].map(([id, reason]) => ({ id, reason, dead: adoptedIds.has(id) })),
        advisory,
        configErrors,
      },
      null,
      2,
    ),
  );
  process.exit(newFindings.length || staleFixed.length || staleGone.length || configErrors.length ? 1 : 0);
}

const group = (rows) => {
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.category)) out.set(r.category, []);
    out.get(r.category).push(r);
  }
  return out;
};

console.log('check-adoption — are the primitives we shipped actually used?\n');

const byCat = group(acceptedFindings);
const counts = [...byCat].map(([c, rows]) => `${rows.length} ${c}`).join(', ');
console.log(
  `  accepted debt (baseline): ${acceptedFindings.length}${counts ? ` — ${counts}` : ''}\n` +
    `  exempt (declared intent): ${exemptById.size}`,
);
for (const [id, reason] of exemptById) console.log(`    · ${id} — ${reason}`);

if (OPT.verbose && acceptedFindings.length) {
  console.log('\n  ── accepted (baselined) items ──');
  for (const [cat, rows] of byCat) {
    console.log(`  ${CATEGORY_LABEL[cat] ?? cat}:`);
    for (const r of rows.sort((a, b) => a.id.localeCompare(b.id)))
      console.log(`    ${r.status === 'test-only' ? '[test-only] ' : ''}${r.id.slice(cat.length + 1)}  (${r.where})`);
  }
}

if (advisory.length) {
  const real = advisory.filter((a) => !a.undecidable);
  const skipped = advisory.filter((a) => a.undecidable);
  console.log(
    `\n  ADVISORY (never fails the gate): ${real.length} cva variant key(s) with no consumer` +
      `${skipped.length ? `, ${skipped.length} undecidable and skipped` : ''}`,
  );
  if (OPT.verbose || real.length) {
    for (const a of real) console.log(`    · ${a.id} — ${a.detail}`);
    if (OPT.verbose) for (const a of skipped) console.log(`    ? ${a.id} — ${a.detail}`);
  }
}

if (deadExemptions.length) {
  console.log('\n  ⚠ exemptions that are no longer needed (the item gained a consumer):');
  for (const id of deadExemptions) console.log(`    · ${id} — remove it from "exempt"`);
}
if (unknownExemptions.length) {
  console.log('\n  ⚠ exemptions that match no known item (renamed or deleted?):');
  for (const id of unknownExemptions) console.log(`    · ${id}`);
}

let failed = false;

if (configErrors.length) {
  failed = true;
  console.error(`\n✗ baseline config is invalid (${configErrors.length}):`);
  for (const c of configErrors) console.error(`  - ${c}`);
}

if (newFindings.length) {
  failed = true;
  console.error(`\n✗ ${newFindings.length} NEWLY unadopted item(s) — a primitive shipped without a consumer:`);
  for (const [cat, rows] of group(newFindings)) {
    console.error(`\n  ${CATEGORY_LABEL[cat] ?? cat}`);
    for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) {
      console.error(`    ${r.status === 'test-only' ? 'TEST-ONLY' : 'UNADOPTED'}  ${r.id.slice(cat.length + 1)}`);
      console.error(`      ${r.where} — ${r.detail}`);
    }
  }
  console.error(
    '\n  Fix one of three ways:\n' +
      '    1. give it a consumer (usually the point of building it);\n' +
      '    2. delete it;\n' +
      '    3. if it is a deliberate reserved seam, add it to "exempt" WITH a reason in\n' +
      `       ${rel(BASELINE_PATH)}.`,
  );
}

if (staleFixed.length || staleGone.length) {
  failed = true;
  console.error(`\n✗ ${staleFixed.length + staleGone.length} STALE baseline entr(ies) — the baseline must shrink:`);
  for (const id of staleFixed) console.error(`  - ${id} — now ADOPTED; debt was paid, remove the row`);
  for (const id of staleGone) console.error(`  - ${id} — no longer exists; remove the row`);
  console.error('  Fix: node scripts/design/check-adoption.mjs --update-baseline');
}

if (failed) process.exit(1);
console.log('\n✓ check-adoption: no newly-unadopted primitives, baseline is current.');
