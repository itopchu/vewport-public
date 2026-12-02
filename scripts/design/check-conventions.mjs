#!/usr/bin/env node
/**
 * check-conventions.mjs — blocking gate for the Vewport code conventions
 * (docs/CONVENTIONS.md) and the design-token rules (docs/UI_DESIGN_SYSTEM.md).
 *
 * Node ESM, built-ins ONLY (mirrors scripts/docs/*.mjs). Do not add an import
 * that needs `pnpm install` — this gate has to keep running against a cold or
 * broken node_modules (that property mattered during a recent outage).
 *
 * Wired into the CI "design gate" step and `make design-check`.
 * Exit 0 when clean, 1 on any NEW violation (see RATCHET BASELINE below).
 *
 *   node scripts/design/check-conventions.mjs                    # the gate
 *   node scripts/design/check-conventions.mjs --update-baseline  # re-record the backlog
 *
 * ── RULES ───────────────────────────────────────────────────────────────────
 *
 *  (1) filename — FILENAME CASE
 *      apps/web/src/hooks/**.ts(x)        -> useXxx (camelCase, use-prefixed)
 *      apps/web/src/stores/**.ts          -> xxx camelCase (no hyphens)
 *      apps/web/src/components/**.tsx      -> PascalCase, EXCEPT components/shared/
 *                                            primitives which are kebab-case
 *      apps/api/src/**.ts                  -> kebab-case + dotted role suffix
 *
 *  (2) no-raw-hex — NO RAW COLOR LITERALS
 *      A raw color literal is forbidden — code must consume semantic tokens
 *      (CSS vars / Tailwind). Detected forms:
 *        · quoted hex in .ts/.tsx          '#265fe0'
 *        · bare hex in .css/.scss          color: #2a2a2a
 *        · rgb()/rgba()/hsl()/hsla()       rgba(38, 95, 224, 0.2)
 *      A color function whose arguments reference var(...) is token-based and
 *      is NOT flagged. oklch()/color-mix() are the token AUTHORING formats and
 *      are likewise not flagged. Scope: apps/web/src, apps/marketing/src,
 *      apps/player/src, packages/<pkg>/src (.ts/.tsx/.css/.scss).
 *      Brand marks, QR codes, designer/canvas element colors, og-image, OAuth
 *      provider logos, the dev harness and tests are exempt (these carry
 *      legitimate non-theme color DATA) — see HEX_EXEMPT_* below.
 *
 *  (3) no-raw-tailwind-palette — NO RAW TAILWIND PALETTE UTILITIES
 *      `text-red-400` / `bg-emerald-500` / `border-sky-300` … bypass the token
 *      system wherever a --tone-* pair exists (globals.css --tone-{neutral,
 *      brand,success,warning,error,info}-{bg,fg}). Only SEMANTIC families are
 *      flagged; the neutral ramps (slate/gray/grey/zinc/neutral/stone) and
 *      black/white/transparent/current/inherit carry no brand meaning and are
 *      never flagged. Scope: apps/web/src + packages/<pkg>/src. apps/marketing is
 *      deliberately OUT of scope this phase — it runs a separate palette.
 *
 *  (4) no-arbitrary-z-index — ENFORCED
 *      `z-[1001]` hard-codes a stacking order that the --z-* scale already
 *      owns (globals.css: --z-dropdown 1000 … --z-tooltip 1600). Both
 *      preconditions for enforcing this have now landed:
 *        a. `theme.extend.zIndex` in apps/web/tailwind.config.ts maps the
 *           --z-* custom properties to named utilities
 *           (`dropdown: 'var(--z-dropdown)'` → `z-dropdown`, …), plus the two
 *           canvas-internal steps (`z-canvas-label` / `z-canvas-guide`) that
 *           deliberately sit off the overlay ladder, and
 *        b. every `z-[...]` call site was migrated onto those utilities, so
 *           the recorded backlog for this rule is 0 — it can only grow by
 *           someone reintroducing a magic number.
 *      Reach for the named layer whose SEMANTICS match the surface (a tooltip
 *      above a popover above a modal above a drawer above a dropdown); if none
 *      fits, the fix is a token in globals.css, not a bracket.
 *      `z-[var(--z-modal)]` is already token-based and is not flagged.
 *
 *  (5) no-sonner-import — NO DIRECT 'sonner' IMPORT OUTSIDE THE FACADE
 *      `apps/web/src/lib/notify.ts` is the ONLY module allowed to import
 *      'sonner' (ADR 191, UX_PROGRAM_2026-08 Phase 4) — every call site uses
 *      `import { notify } from '@/lib/notify'` instead of `toast` from
 *      'sonner', so severity → duration/affordance is pinned centrally
 *      instead of re-decided ad hoc. Recorded backlog is 0 — it can only
 *      grow by someone reintroducing a direct sonner import. Scope:
 *      apps/web/src. See docs/UI_DESIGN_SYSTEM.md "Notification surfaces".
 *
 * ── RATCHET BASELINE ────────────────────────────────────────────────────────
 * scripts/design/conventions-baseline.json records the KNOWN, PRE-EXISTING
 * backlog as a per-rule, per-file violation COUNT. Semantics:
 *
 *   · current count > baseline count for a file  -> NEW violation, gate FAILS.
 *   · a file with violations that is absent from the baseline -> gate FAILS.
 *     (So a brand-new file cannot introduce a violation, and an old file
 *      cannot accumulate more of them. The baseline can never grow silently —
 *      growing it requires an explicit --update-baseline run, which shows up
 *      in the diff and in review.)
 *   · current count < baseline count -> a violation was FIXED. The gate stays
 *     GREEN and prints a "baseline can shrink" notice asking for an
 *     --update-baseline run, so the ratchet tightens and the win cannot be
 *     silently spent later.
 *   · report-only rules are recorded for visibility but never fail the gate.
 *
 * Regenerate with:
 *   node scripts/design/check-conventions.mjs --update-baseline
 * Only ever run that AFTER you have looked at what it is about to record — the
 * baseline is a debt ledger, not a mute button.
 */
import { readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative, sep } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const BASELINE_PATH = resolve(HERE, 'conventions-baseline.json');

const ARGV = process.argv.slice(2);
const UPDATE_BASELINE = ARGV.includes('--update-baseline');

/**
 * Rule registry. `enforced: false` = report-only (printed, never fails).
 * Order here is the order rules are reported in.
 */
const RULES = [
  { id: 'filename', enforced: true },
  { id: 'no-raw-hex', enforced: true },
  { id: 'no-raw-tailwind-palette', enforced: true },
  { id: 'no-arbitrary-z-index', enforced: true },
  { id: 'no-sonner-import', enforced: true },
];

/** @type {{rule: string, file: string, line: number|null, text: string}[]} */
const violations = [];

function report(rule, file, line, message) {
  // Output style is load-bearing (people grep these): "<rule>: <path>[:<line>] — <message>".
  const where = line === null ? file : `${file}:${line}`;
  violations.push({ rule, file, line, text: `${rule}: ${where} — ${message}` });
}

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
      if (['node_modules', '.next', 'dist', '.turbo', 'coverage', 'out'].includes(e.name)) continue;
      walk(full, onFile);
    } else if (e.isFile()) {
      onFile(full);
    }
  }
}

function rel(p) {
  return relative(REPO, p).split(sep).join('/');
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** `packages/<name>/src` for every workspace package that has one. */
function packageSrcRoots() {
  const pkgs = resolve(REPO, 'packages');
  let names = [];
  try {
    names = readdirSync(pkgs, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
  return names.map((n) => resolve(pkgs, n, 'src')).filter(isDir);
}

/** Collect { full, p } for every file under `roots` matching one of `exts`. */
function collectFiles(roots, exts) {
  const out = [];
  const seen = new Set();
  for (const root of roots) {
    walk(root, (full) => {
      const p = rel(full);
      if (seen.has(p)) return;
      if (!exts.some((e) => p.endsWith(e))) return;
      seen.add(p);
      out.push({ full, p });
    });
  }
  return out;
}

// ── (1) filename case ────────────────────────────────────────────────────────
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const CAMEL = /^[a-z][A-Za-z0-9]*$/;
const HOOK = /^use[A-Z0-9][A-Za-z0-9]*$/;
const API_KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)*$/;

function baseName(file) {
  const name = file.split('/').pop();
  return name.replace(/\.(tsx|ts)$/, '');
}

function isTest(p) {
  return p.includes('/__tests__/') || /\.(test|spec)\.(ts|tsx)$/.test(p);
}

function checkFilenames() {
  const WEB = resolve(REPO, 'apps/web/src');
  walk(WEB, (full) => {
    const p = rel(full);
    if (!/\.(ts|tsx)$/.test(p) || isTest(p) || p.endsWith('.d.ts')) return;
    const base = baseName(p);

    if (p.includes('/hooks/')) {
      if (!HOOK.test(base)) report('filename', p, null, `hooks must be camelCase use<Name> (got "${base}")`);
      return;
    }
    if (p.includes('/stores/')) {
      if (base !== 'index' && !CAMEL.test(base)) report('filename', p, null, `stores must be camelCase <name>Store (got "${base}")`);
      return;
    }
    if (p.includes('/components/') && p.endsWith('.tsx')) {
      // Components may be PascalCase (domain components / shared composites) OR
      // kebab-case (shared primitives + legacy layout/billing components — both
      // are established in the tree). Forbidden: camelCase (signals a misplaced
      // hook — hooks live in hooks/) and snake_case.
      if (!PASCAL.test(base) && !KEBAB.test(base))
        report('filename', p, null, `component files must be PascalCase or kebab-case, not camelCase/snake_case (got "${base}"); hooks belong in apps/web/src/hooks/`);
    }
  });

  const API = resolve(REPO, 'apps/api/src');
  walk(API, (full) => {
    const p = rel(full);
    if (!p.endsWith('.ts') || isTest(p) || p.endsWith('.d.ts')) return;
    if (p.includes('/migrations/') || p.endsWith('/main.ts')) return;
    const name = p.split('/').pop().replace(/\.ts$/, '');
    if (!API_KEBAB.test(name)) report('filename', p, null, `NestJS files are kebab-case + dotted role suffix (got "${name}")`);
  });
}

// ── (2) no raw color ─────────────────────────────────────────────────────────
// Exempt files (legitimate non-theme color: brand marks, QR, designer element
// colors, og-image, OAuth provider logos, dev harness, tests). Keep in lockstep
// with the ESLint no-restricted-syntax override globs in .eslintrc.json.
const HEX_EXEMPT_SUFFIX = [
  'vewport-mark.tsx', // brand SVG mark
  'opengraph-image.tsx', // og-image generation
  'PairingCodeView.tsx', // QR code rendering
  'TwoFactorSettingsCard.tsx', // 2FA QR code rendering
  'useAlignmentGuides.ts', // designer smart-guide overlay color
  'FederatedAuthButtons.tsx', // OAuth provider brand logo colors (Google/Microsoft/Odoo)
  'KioskAppDialog.tsx', // kiosk template brand/accent color DEFAULTS (content, not app theme)
  // ── added with the scope broadening (same intent, new roots) ──
  'VewportMark.tsx', // apps/marketing copy of the brand SVG mark (same asset as vewport-mark.tsx)
];
const HEX_EXEMPT_INCLUDES = [
  '/designer/', // canvas editor: element colors, tool overlays, lane palettes are content/tool data, not app theme
  '/compositions/editor/', // composition canvas element colors
  '/video-walls/editor/', // video-wall canvas element colors
  '/dev/', // dev-only harness pages
  '/app/layout.tsx', // PWA <meta theme-color> + og-image gradient
  '/admin/setup-2fa/', // admin TOTP enrollment QR code rendering
  // ── added with the scope broadening (same intent, new roots) ──
  'packages/design-engine/src/', // Fabric wrapper: element fills/strokes + canvas chrome ARE content color
  'packages/renderer/src/', // shared playlist/design renderer: paints user content color
];
const HEX_LITERAL = /(['"`])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\1/g;
// Bare hex in stylesheets (`color: #2a2a2a`). Anchored on a non-word char so
// `--brand-500` style identifiers and `url(#filter)` refs do not match, and
// length-restricted to the four legal hex forms so `#root {` / `#__next {` id
// selectors cannot be mistaken for a color.
const CSS_HEX = /(^|[^\w#-])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F\w-])/g;
// rgb()/rgba()/hsl()/hsla() — the hole the old hex-only rule left wide open.
const COLOR_FN = /(?<![\w-])(rgba?|hsla?)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;

const GEN_BEGIN = '>>> GENERATED design tokens';
const GEN_END = '<<< END GENERATED design tokens';

function hexExempt(p) {
  if (isTest(p)) return true;
  if (HEX_EXEMPT_SUFFIX.some((s) => p.endsWith(s))) return true;
  if (HEX_EXEMPT_INCLUDES.some((s) => p.includes(s))) return true;
  return false;
}

/**
 * Blank out CSS block comments (newlines preserved so line numbers still line
 * up). Stylesheets carry long explanatory comment blocks that name colors;
 * flagging those is noise, not a design violation.
 */
function blankBlockComments(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('/*', i);
    if (open === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, open);
    let close = text.indexOf('*/', open + 2);
    if (close === -1) close = text.length - 2;
    const body = text.slice(open, close + 2);
    out += body.replace(/[^\n]/g, ' ');
    i = close + 2;
  }
  return out;
}

/** True when the color function is token-driven, e.g. rgba(var(--x), .5). */
function isTokenDriven(args) {
  return args.includes('var(');
}

function checkRawColor() {
  const roots = [
    resolve(REPO, 'apps/web/src'),
    resolve(REPO, 'apps/marketing/src'),
    resolve(REPO, 'apps/player/src'),
    ...packageSrcRoots(),
  ];
  // Tailwind configs live OUTSIDE every `src` root but author real theme
  // colour — `apps/web/tailwind.config.ts` carried a hardcoded
  // `rgba(38, 95, 224, 0.3)` copy of `--glow-primary` that no longer tracked
  // the token. Scanned as individual files since the roots are directories.
  const extraFiles = ['apps/web/tailwind.config.ts', 'apps/marketing/tailwind.config.ts']
    .map((rel) => ({ full: resolve(REPO, rel), p: rel }))
    .filter(({ full }) => existsSync(full));
  for (const { full, p } of [...collectFiles(roots, ['.ts', '.tsx', '.css', '.scss']), ...extraFiles]) {
    if (p.endsWith('.d.ts') || hexExempt(p)) continue;
    const isStyle = /\.(css|scss)$/.test(p);
    const raw = readFileSync(full, 'utf8');
    // Marker detection runs on the RAW lines: the region markers are themselves
    // CSS comments, so reading them off the comment-blanked copy would erase
    // them and let the whole generated block through.
    const rawLines = raw.split(/\r?\n/);
    const lines = isStyle ? blankBlockComments(raw).split(/\r?\n/) : rawLines;
    let inGenerated = false;
    lines.forEach((line, i) => {
      // The token region of globals.css is machine-written by
      // scripts/design/build-tokens.mjs from design/tokens/vewport.tokens.json.
      // Flagging generated output is a false positive that teaches people to
      // ignore the gate — skip the whole region, markers included.
      const rawLine = rawLines[i] ?? '';
      if (rawLine.includes(GEN_BEGIN)) {
        inGenerated = true;
        return;
      }
      if (rawLine.includes(GEN_END)) {
        inGenerated = false;
        return;
      }
      if (inGenerated) return;

      let m;
      if (!isStyle) {
        HEX_LITERAL.lastIndex = 0;
        while ((m = HEX_LITERAL.exec(line))) {
          report('no-raw-hex', p, i + 1, `"${m[0]}" — use a semantic token (var(--surface-*/--text-*/--accent…)) or add the file to the design-rule allowlist if it is legitimate non-theme color`);
        }
      } else {
        CSS_HEX.lastIndex = 0;
        while ((m = CSS_HEX.exec(line))) {
          report('no-raw-hex', p, i + 1, `"#${m[2]}" — use a semantic token (var(--surface-*/--text-*/--accent…)) or add the file to the design-rule allowlist if it is legitimate non-theme color`);
        }
      }

      COLOR_FN.lastIndex = 0;
      while ((m = COLOR_FN.exec(line))) {
        if (isTokenDriven(m[2])) continue;
        if (!/\d/.test(m[2])) continue; // rgb(from …) relative-color syntax, no literal channels
        report('no-raw-hex', p, i + 1, `"${m[0].trim()}" — use a semantic token (var(--surface-*/--text-*/--accent…)) or add the file to the design-rule allowlist if it is legitimate non-theme color`);
      }
    });
  }
}

// ── (3) no raw tailwind palette ──────────────────────────────────────────────
// Only families that carry semantic/brand meaning and therefore have a
// --tone-* equivalent. slate/gray/grey/zinc/neutral/stone (and
// black/white/transparent/current/inherit) are structural neutrals — never
// flagged.
const TW_SEMANTIC_FAMILIES = [
  'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal',
  'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose',
];
const TW_UTILITY_PREFIXES = [
  'text', 'bg', 'border-[xytrbles]', 'border', 'ring-offset', 'ring', 'outline',
  'divide-[xy]', 'divide', 'fill', 'stroke', 'shadow', 'accent', 'caret',
  'decoration', 'placeholder', 'from', 'via', 'to',
];
const TW_PALETTE = new RegExp(
  `(?<![\\w-])(?:${TW_UTILITY_PREFIXES.join('|')})-(?:${TW_SEMANTIC_FAMILIES.join('|')})-(?:50|[1-9]00|950)(?![\\w-])`,
  'g'
);

function checkTailwindPalette() {
  // apps/marketing is intentionally excluded — it runs a deliberately separate
  // palette system and is out of scope this phase.
  const roots = [resolve(REPO, 'apps/web/src'), ...packageSrcRoots()];
  for (const { full, p } of collectFiles(roots, ['.ts', '.tsx', '.css', '.scss'])) {
    if (p.endsWith('.d.ts') || isTest(p)) continue;
    const lines = readFileSync(full, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      let m;
      TW_PALETTE.lastIndex = 0;
      while ((m = TW_PALETTE.exec(line))) {
        report('no-raw-tailwind-palette', p, i + 1, `"${m[0]}" — use a --tone-* pair (tone-{success,warning,error,info,brand,neutral}-{bg,fg}) or a semantic token utility; raw palette classes bypass the theme`);
      }
    });
  }
}

// ── (4) no arbitrary z-index — the --z-* scale is wired, so this is a gate ───
const ARBITRARY_Z = /(?<![\w-])-?z-\[([^\]]+)\]/g;

function checkArbitraryZIndex() {
  const roots = [resolve(REPO, 'apps/web/src'), ...packageSrcRoots()];
  for (const { full, p } of collectFiles(roots, ['.ts', '.tsx', '.css', '.scss'])) {
    if (p.endsWith('.d.ts') || isTest(p)) continue;
    const lines = readFileSync(full, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      let m;
      ARBITRARY_Z.lastIndex = 0;
      while ((m = ARBITRARY_Z.exec(line))) {
        if (m[1].includes('var(') || m[1].includes('--z-')) continue; // already token-driven
        report('no-arbitrary-z-index', p, i + 1, `"${m[0]}" — hard-coded stacking order; use a named layer off the --z-* scale (z-dropdown/z-sticky/z-drawer/z-modal/z-popover/z-toast/z-tooltip, or z-canvas-label/z-canvas-guide inside a canvas), wired in apps/web/tailwind.config.ts theme.extend.zIndex`);
      }
    });
  }
}

// ── (5) no direct 'sonner' import outside the notify facade ─────────────────
const SONNER_IMPORT = /from\s+['"]sonner['"]/;
const SONNER_ALLOWLIST_SUFFIX = ['lib/notify.ts'];

function checkSonnerImport() {
  const roots = [resolve(REPO, 'apps/web/src')];
  for (const { full, p } of collectFiles(roots, ['.ts', '.tsx'])) {
    if (p.endsWith('.d.ts')) continue;
    if (SONNER_ALLOWLIST_SUFFIX.some((s) => p.endsWith(s))) continue;
    const lines = readFileSync(full, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (SONNER_IMPORT.test(line)) {
        report('no-sonner-import', p, i + 1, `direct 'sonner' import — use \`import { notify } from '@/lib/notify'\` instead (apps/web/src/lib/notify.ts is the only allowed 'sonner' import site)`);
      }
    });
  }
}

// ── ratchet baseline ─────────────────────────────────────────────────────────
function currentCounts() {
  /** @type {Record<string, Record<string, number>>} */
  const byRule = {};
  for (const r of RULES) byRule[r.id] = {};
  for (const v of violations) {
    if (!byRule[v.rule]) byRule[v.rule] = {};
    byRule[v.rule][v.file] = (byRule[v.rule][v.file] ?? 0) + 1;
  }
  return byRule;
}

function sortedFileMap(map) {
  const out = {};
  for (const k of Object.keys(map).sort()) out[k] = map[k];
  return out;
}

function buildBaseline(counts) {
  const rules = {};
  for (const r of RULES) {
    const files = sortedFileMap(counts[r.id] ?? {});
    rules[r.id] = {
      reportOnly: !r.enforced,
      total: Object.values(files).reduce((a, b) => a + b, 0),
      files,
    };
  }
  return {
    $comment:
      'Ratchet baseline for scripts/design/check-conventions.mjs. Per-rule, per-file counts of KNOWN pre-existing violations. ' +
      'A count above the recorded number (or a violation in a file that is not listed) FAILS the gate. ' +
      'A count below it is a fix — the gate stays green and asks you to re-run --update-baseline so the ratchet tightens. ' +
      'Regenerate with: node scripts/design/check-conventions.mjs --update-baseline. ' +
      'This file is a debt ledger: shrink it, never grow it.',
    generatedAt: new Date().toISOString(),
    rules,
  };
}

function loadBaseline() {
  let text;
  try {
    text = readFileSync(BASELINE_PATH, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.rules !== 'object') return null;
    return parsed;
  } catch (err) {
    console.error(`✗ check-conventions: ${rel(BASELINE_PATH)} is not valid JSON — ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

// ── run ──────────────────────────────────────────────────────────────────────
checkFilenames();
checkRawColor();
checkTailwindPalette();
checkArbitraryZIndex();
checkSonnerImport();

const counts = currentCounts();

if (UPDATE_BASELINE) {
  const next = buildBaseline(counts);
  writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(`✓ check-conventions: baseline rewritten -> ${rel(BASELINE_PATH)}`);
  for (const r of RULES) {
    const entry = next.rules[r.id];
    const fileCount = Object.keys(entry.files).length;
    console.log(`  · ${r.id}${entry.reportOnly ? ' (report-only)' : ''}: ${entry.total} violation(s) across ${fileCount} file(s)`);
  }
  process.exit(0);
}

const baseline = loadBaseline();
if (!baseline) {
  console.error(`✗ check-conventions: missing/unreadable baseline at ${rel(BASELINE_PATH)}.`);
  console.error('  Generate it with: node scripts/design/check-conventions.mjs --update-baseline');
  process.exit(1);
}

const newViolations = []; // enforced rules only — these fail the build
const shrunk = []; // { rule, file, was, now } — enforced rules only
const reportOnlySummary = []; // one line per report-only rule
const reportOnlyNew = []; // report-only findings ABOVE baseline — printed in full, still never fatal

for (const r of RULES) {
  if (!r.enforced) {
    // A report-only rule stays QUIET at baseline (a wall of known findings on
    // every run is how gate output stops being read) but prints in full the
    // moment a call site is added above the recorded count.
    const base = baseline.rules?.[r.id]?.files ?? {};
    const cur = counts[r.id] ?? {};
    const hits = violations.filter((v) => v.rule === r.id);
    let added = 0;
    for (const f of new Set([...Object.keys(base), ...Object.keys(cur)])) {
      const was = base[f] ?? 0;
      const now = cur[f] ?? 0;
      if (now > was) {
        added += now - was;
        for (const h of hits) if (h.file === f) reportOnlyNew.push(h);
      }
    }
    reportOnlySummary.push(
      `${r.id} (report-only, never fails): ${hits.length} finding(s) in ${Object.keys(cur).length} file(s)` +
        (added ? ` — ${added} ABOVE baseline` : ' — all at baseline')
    );
    continue;
  }
  const base = baseline.rules?.[r.id]?.files ?? {};
  const cur = counts[r.id] ?? {};
  const files = [...new Set([...Object.keys(base), ...Object.keys(cur)])].sort();
  for (const f of files) {
    const was = base[f] ?? 0;
    const now = cur[f] ?? 0;
    if (now > was) {
      for (const h of violations) if (h.rule === r.id && h.file === f) newViolations.push({ ...h, was, now });
    } else if (now < was) {
      shrunk.push({ rule: r.id, file: f, was, now });
    }
  }
}

for (const line of reportOnlySummary) console.log(`ℹ check-conventions: ${line}`);
if (reportOnlyNew.length) {
  console.log('  New call sites (NOT failing the build — see the rule header for what must land before it can be enforced):');
  for (const v of reportOnlyNew) console.log(`  - ${v.text}`);
}

if (shrunk.length) {
  const fixed = shrunk.reduce((a, s) => a + (s.was - s.now), 0);
  console.log(`↓ check-conventions: ${fixed} violation(s) fixed in ${shrunk.length} file(s) — the baseline can shrink.`);
  for (const s of shrunk) console.log(`  - ${s.rule}: ${s.file} — baseline ${s.was} -> now ${s.now}`);
  console.log('  Lock the win in: node scripts/design/check-conventions.mjs --update-baseline');
}

if (newViolations.length) {
  console.error(`✗ check-conventions: ${newViolations.length} NEW violation(s) (see docs/CONVENTIONS.md + docs/UI_DESIGN_SYSTEM.md):`);
  for (const v of newViolations) console.error(`  - ${v.text}`);
  const regressed = [...new Set(newViolations.map((v) => `${v.rule}|${v.file}|${v.was}|${v.now}`))];
  console.error('  Files above their recorded baseline:');
  for (const key of regressed) {
    const [rule, file, was, now] = key.split('|');
    console.error(`  - ${rule}: ${file} — baseline allows ${was}, found ${now}`);
  }
  console.error('  Fix the violation. Only run --update-baseline when the new count is deliberate and reviewed.');
  process.exit(1);
}

const enforced = RULES.filter((r) => r.enforced);
const enforcedTotals = enforced
  .map((r) => `${r.id}=${baseline.rules?.[r.id]?.total ?? 0}`)
  .join(' ');
console.log(`✓ check-conventions: ${enforced.map((r) => r.id).join(' + ')} clean vs baseline (recorded backlog: ${enforcedTotals}).`);
