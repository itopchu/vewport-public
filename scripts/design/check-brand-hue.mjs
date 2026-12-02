#!/usr/bin/env node
/**
 * check-brand-hue.mjs — blocking gate for THE ONE brand hue.
 *
 * The product is a blue-white theme. `#265fe0` is the brand blue, and in OKLCH
 * it is L 0.5296 / C 0.2057 / H 263.2. Every accent/brand ROLE — the fill, the
 * hover step, the accent text stop, the ring, the glow — must resolve to that
 * hue family. This gate makes that enforceable instead of a preference nobody
 * can check.
 *
 * WHY IT EXISTS: an audit found three different brand hues shipping at once —
 * the design tokens at 263 (correct), apps/marketing self-labelled "indigo" at
 * 274/252, a violet companion at 302/290 driving `--accent-fg`/`--accent-bright`,
 * and apps/kiosk hard-coding `#4f46e5` (H 277.0) — the Tailwind/shadcn default
 * indigo-violet, i.e. the generic "AI purple" tell.
 *
 * ⚠ OKLCH HUE IS NOT HSL HUE. 263 is BLUE in OKLCH; the same number is violet
 *   in HSL. Never eyeball a hue number — this file COMPUTES it, and its own
 *   conversion is self-tested against three reference colors on every run.
 *
 * WHAT IS GOVERNED — theme accent roles only:
 *   (a) accent hue dials      `--hue-brand: <n>`   (also --hue-accent/--hue-primary)
 *   (b) accent-role colors    any `--*accent*` / `--*brand*` / `--*primary*`
 *                             custom property in a source .css file or in the
 *                             design tokens, resolved through var() chains,
 *                             color-mix(), oklch(), hex, rgb().
 * WHAT IS NOT — per-design/per-widget CONTENT colour (seed designs, sample
 * content, widget defaults, canvas element fills). Those are user data that
 * legitimately spans the whole wheel; see CONTENT_COLOR_PATHS below.
 *
 * Node ESM, built-ins only — no install step, no dependencies (mirrors
 * scripts/design/check-conventions.mjs and check-contrast.mjs).
 *
 * Usage:
 *   node scripts/design/check-brand-hue.mjs              # gate (exit 1 on violation)
 *   node scripts/design/check-brand-hue.mjs --verbose    # list every checked declaration
 *   node scripts/design/check-brand-hue.mjs --self-test  # print the conversion self-test only
 *
 * Exit 0 clean (PARKED + ADVISORY findings never fail the build), 1 on any
 * blocking violation.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative, sep } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const verbose = process.argv.includes('--verbose');
const selfTestOnly = process.argv.includes('--self-test');

/* ══════════════════════════════════════════════════════════════════════════ *
 * ALLOWLIST — the whole policy, in one auditable block.
 * A human should be able to read this and know exactly what the gate governs.
 * ══════════════════════════════════════════════════════════════════════════ */

/** The brand hue band, in OKLCH degrees. Wide enough to TUNE the blue, tight
 *  enough to REJECT 277 (indigo-violet / #4f46e5 / #6366f1 — the AI-purple tell). */
const HUE_MIN = 255;
const HUE_MAX = 268;

/** The canonical brand colour, quoted in every failure message so the fix is obvious. */
const BRAND_HEX = '#265fe0';

/** Hue dials that ARE the accent. Their number is checked directly. */
const ACCENT_HUE_DIALS = ['--hue-brand', '--hue-accent', '--hue-primary'];

/**
 * Hue dials that are NOT the accent — allowlisted BY NAME with the reason.
 * A colour whose hue derives from one of these is reported as "allowlisted",
 * never as a pass and never as a violation, so the exemption stays visible.
 */
const ALLOWLISTED_HUE_DIALS = {
  '--hue-cool': 'decorative cyan companion (~208–210) — aurora/gradient bleed, never an accent fill or accent text',
  '--hue-violet': 'decorative violet companion (~290–302) — aurora/gradient/glass-edge bleed ONLY; must never drive an accent role',
  '--hue-neutral': 'neutral surface/text tint dial (~264) — greys, not an accent',
  '--hue-success': 'status hue 152 (green) — out of scope',
  '--hue-warning': 'status hue 78 (amber) — out of scope',
  '--hue-error': 'status hue 25 (red) — out of scope',
  '--hue-info': 'status hue 230 (info blue) — out of scope',
};

/**
 * Leading role segment ⇒ the property is NOT an accent role even though its
 * name contains "primary"/"brand"/"accent". `--bg-primary` is a background,
 * `--text-primary` is body text, `--glow-primary` is a shadow.
 */
const NON_ACCENT_ROLE_PREFIXES = ['bg', 'background', 'text', 'fg', 'surface', 'border', 'shadow', 'glow', 'gradient', 'font', 'radius', 'space'];

/**
 * PARKED areas — real violations, reported in full, but NOT blocking today.
 * apps/kiosk is parked behind KIOSK_ENABLED (ADR 160) and ships to nobody.
 */
const PARKED_PATHS = ['apps/kiosk/'];

/**
 * CONTENT colour, not theme colour: per-design / per-widget / seed-data accents
 * that a user picks and overrides. These legitimately span the whole wheel
 * (amber menus, emerald queues, rose promos) and are NOT governed by the brand
 * hue. Counted and summarised so the exemption is visible, never silent.
 *
 * The `/designer/` entry mirrors the exemption already established in
 * scripts/design/check-conventions.mjs ("canvas editor: element colors, tool
 * overlays, lane palettes are content/tool data, not app theme").
 */
const CONTENT_COLOR_PATHS = [
  'apps/api/scripts/seed.ts', // demo designs/templates seeded per-vertical
  'apps/api/src/migrations/', // shipped seed migrations — immutable history, template content colour
  'apps/api/src/modules/onboarding/sample-content.catalog.ts', // onboarding sample designs
  'apps/web/src/components/designer/', // canvas element colour pickers + timeline legend palette
  'packages/shared-types/src/widgets.ts', // per-widget default config (user-editable)
  'packages/renderer/src/elements/', // rendered element/widget content colour
  'packages/design-engine/src/elements/', // canvas element default fills
];

/**
 * The generic "AI purple" tells, by exact literal: Tailwind/shadcn default
 * indigo-500 and indigo-600. Both compute to OKLCH hue ~277 — outside the band
 * and unmistakably the stock palette this product does NOT use. Reported as
 * ADVISORY wherever they appear in non-content source, even when the surrounding
 * identifier is not accent-named (a `SELECTION_BORDER_COLOR` is still chrome).
 * This is a named literal list, NOT a hue-range heuristic — it cannot drift.
 */
const AI_PURPLE_LITERALS = {
  '#6366f1': 'Tailwind indigo-500 — the stock shadcn accent',
  '#4f46e5': 'Tailwind indigo-600 — the stock shadcn accent (dark step)',
};

/** Directories that never hold authored source. */
const SKIP_DIRS = ['node_modules', '.next', 'dist', 'build', '.turbo', 'coverage', 'out', '.git', 'graphify-out', '__snapshots__'];

/** Below this OKLCH chroma a colour is visually neutral — its hue is meaningless. */
const CHROMA_FLOOR = 0.02;

/* ══════════════════════════════════════════════════════════════════════════ *
 * sRGB → linear → OKLab → OKLCH. Implemented inline; no dependencies.
 * Matrices match scripts/design/check-contrast.mjs (Ottosson's OKLab).
 * ══════════════════════════════════════════════════════════════════════════ */

const decodeGamma = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

/** Linear-light sRGB triple → { L, C, h } in OKLCH (h in degrees, 0–360). */
function linearRgbToOklch([R, G, B]) {
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.hypot(a, b);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { L, C, h };
}

/** Gamma-encoded sRGB channels (0–255) → OKLCH. */
const srgb255ToOklch = (r, g, b) => linearRgbToOklch([decodeGamma(r / 255), decodeGamma(g / 255), decodeGamma(b / 255)]);

/** "#rgb" | "#rrggbb" | "#rrggbbaa" → OKLCH, or null. */
function hexToOklch(value) {
  const m = /^#([0-9a-f]{3,8})$/i.exec(value.trim());
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join('');
  if (hex.length !== 6 && hex.length !== 8) return null;
  const n = (i) => parseInt(hex.slice(i, i + 2), 16);
  return srgb255ToOklch(n(0), n(2), n(4));
}

/* ── conversion self-test ─────────────────────────────────────────────────
 * Three reference colours with independently verified hues. If the maths here
 * is wrong the gate reports garbage, so this runs on EVERY invocation and hard
 * fails before a single file is scanned.
 * ---------------------------------------------------------------------- */
const SELF_TEST = [
  { hex: '#265fe0', hue: 263.2, note: 'Vewport brand blue — the target' },
  { hex: '#6366f1', hue: 277.1, note: 'Tailwind indigo-500 — off-brand' },
  { hex: '#4f46e5', hue: 277.0, note: 'Tailwind indigo-600 — off-brand (kiosk)' },
];

function runSelfTest({ print }) {
  const rows = [];
  let bad = 0;
  for (const { hex, hue, note } of SELF_TEST) {
    const got = hexToOklch(hex);
    const ok = Math.abs(got.h - hue) <= 0.1;
    if (!ok) bad++;
    rows.push(`  ${ok ? '✓' : '✗'}  ${hex} → L ${got.L.toFixed(4)} / C ${got.C.toFixed(4)} / H ${got.h.toFixed(1)}  (expected H ${hue.toFixed(1)})  — ${note}`);
  }
  if (print || bad) {
    console.log('CONVERSION SELF-TEST (sRGB → linear → OKLab → OKLCH)');
    for (const r of rows) console.log(r);
    console.log('');
  }
  if (bad) {
    console.error(`✗ check-brand-hue: OKLCH conversion is WRONG (${bad}/${SELF_TEST.length} reference colours off). Refusing to report hues.`);
    process.exit(1);
  }
}

/* ══════════════════════════════════════════════════════════════════════════ *
 * Value resolution — var() chains, color-mix(), oklch(), hex, rgb().
 * Returns every hue a declaration can resolve to (a theme file declares the
 * same property once per theme block), tagged with the hue dial it came from.
 * ══════════════════════════════════════════════════════════════════════════ */

const NAMED_ACHROMATIC = new Set(['transparent', 'white', 'black', 'currentcolor', 'inherit', 'none', 'unset', 'initial']);

/** Split on top-level commas, ignoring commas nested inside parentheses. */
function splitTopLevel(input) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of input) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** Strip a trailing/leading `<number>%` off a color-mix component. */
function stripPercentage(component) {
  const trail = component.match(/^(.*?)\s+[\d.]+%$/);
  if (trail) return trail[1].trim();
  const lead = component.match(/^[\d.]+%\s+(.*)$/);
  if (lead) return lead[1].trim();
  return component.trim();
}

/** Find balanced `fn(...)` spans inside a larger value (shadows, gradients). */
function extractFunctions(value, names) {
  const found = [];
  for (const name of names) {
    let from = 0;
    for (;;) {
      const at = value.indexOf(`${name}(`, from);
      if (at === -1) break;
      let depth = 0;
      let end = -1;
      for (let i = at + name.length; i < value.length; i++) {
        if (value[i] === '(') depth++;
        else if (value[i] === ')') {
          depth--;
          if (depth === 0) { end = i; break; }
        }
      }
      if (end === -1) break;
      found.push(value.slice(at, end + 1));
      from = end + 1;
    }
  }
  return found;
}

/**
 * Resolve a CSS value to the set of hues it can produce.
 * @returns {{ h: number, c: number, dial: string|null }[]} — achromatic results
 *          are dropped (a near-grey or fully transparent colour has no hue).
 */
function huesOf(value, ctx, depth = 0, seen = new Set()) {
  if (value == null || depth > 16) return [];
  const raw = String(value).trim().replace(/\s+/g, ' ');
  if (!raw) return [];
  const lower = raw.toLowerCase();

  if (NAMED_ACHROMATIC.has(lower)) return [];

  // var(--x) / var(--x, fallback)
  const v = /^var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]+))?\)$/.exec(raw);
  if (v) {
    const name = v[1];
    const out = [];
    if (!seen.has(name)) {
      const next = new Set(seen).add(name);
      for (const decl of ctx.vars.get(name) ?? []) out.push(...huesOf(decl, ctx, depth + 1, next));
      if (v[2]) out.push(...huesOf(v[2], ctx, depth + 1, next));
    }
    return out;
  }

  // hex
  const hex = hexToOklch(raw);
  if (hex) return hex.C < CHROMA_FLOOR ? [] : [{ h: hex.h, c: hex.C, dial: null }];

  // rgb() / rgba()
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/i.exec(raw);
  if (rgb) {
    const col = srgb255ToOklch(parseFloat(rgb[1]), parseFloat(rgb[2]), parseFloat(rgb[3]));
    return col.C < CHROMA_FLOOR ? [] : [{ h: col.h, c: col.C, dial: null }];
  }

  // oklch(L C H [/ A]) — H may be a var() pointing at a hue dial.
  const okl = /^oklch\(\s*([\d.]+%?)\s+([\d.]+%?)\s+(var\(\s*--[\w-]+\s*\)|[-\d.]+(?:deg)?)\s*(?:\/\s*[\d.]+%?\s*)?\)$/i.exec(raw);
  if (okl) {
    let c = parseFloat(okl[2]);
    if (okl[2].endsWith('%')) c = c / 100 * 0.4; // oklch chroma percentages are relative to 0.4
    let hueToken = okl[3].trim();
    let dial = null;
    const hv = /^var\(\s*(--[\w-]+)\s*\)$/.exec(hueToken);
    if (hv) {
      dial = hv[1];
      hueToken = ctx.hues.get(dial);
    }
    const h = parseFloat(hueToken);
    if (!Number.isFinite(h)) return [];
    if (c < CHROMA_FLOOR) return [];
    return [{ h: ((h % 360) + 360) % 360, c, dial }];
  }

  // color-mix(in <space>, A p%, B q%) — the hue comes from whichever side has one.
  const mix = /^color-mix\(\s*([\s\S]+)\s*\)$/i.exec(raw);
  if (mix) {
    const parts = splitTopLevel(mix[1]);
    const out = [];
    for (const part of parts.slice(1)) out.push(...huesOf(stripPercentage(part), ctx, depth + 1, seen));
    return out;
  }

  // Anything else (shadows, gradients, multi-value): pull out embedded colours.
  const nested = extractFunctions(raw, ['color-mix', 'oklch', 'rgba', 'rgb', 'var']);
  const out = [];
  for (const fn of nested) out.push(...huesOf(fn, ctx, depth + 1, seen));
  for (const m of raw.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) out.push(...huesOf(m[0], ctx, depth + 1, seen));
  return out;
}

/* ══════════════════════════════════════════════════════════════════════════ *
 * Role classification
 * ══════════════════════════════════════════════════════════════════════════ */

/** Is this custom-property / constant name an ACCENT role? */
function isAccentRole(name) {
  const segments = name.replace(/^--/, '').toLowerCase().split(/[-_]/).filter(Boolean);
  if (!segments.some((s) => s === 'accent' || s === 'brand' || s === 'primary')) return false;
  if (NON_ACCENT_ROLE_PREFIXES.includes(segments[0])) return false;
  return true;
}

/**
 * Blank out comment bodies (preserving offsets and newlines) so a hex quoted in
 * prose is never mistaken for a declaration. Real cases in this repo: a kiosk
 * comment explaining why `#6366f1` was REJECTED, and a DesignEngine doc-block.
 */
function maskComments(text, { line = true } = {}) {
  const out = [...text];
  let i = 0;
  let quote = null;
  while (i < out.length) {
    const ch = out[i];
    if (quote) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; i++; continue; }
    if (ch === '/' && out[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? out.length : end + 2;
      for (let j = i; j < stop; j++) if (out[j] !== '\n') out[j] = ' ';
      i = stop;
      continue;
    }
    if (line && ch === '/' && out[i + 1] === '/') {
      while (i < out.length && out[i] !== '\n') out[i++] = ' ';
      continue;
    }
    i++;
  }
  return out.join('');
}

const isParked = (p) => PARKED_PATHS.some((prefix) => p.startsWith(prefix));
const isContentColor = (p) => CONTENT_COLOR_PATHS.some((prefix) => p.startsWith(prefix));
const rel = (p) => relative(REPO, p).split(sep).join('/');
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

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
      if (SKIP_DIRS.includes(e.name)) continue;
      walk(full, onFile);
    } else if (e.isFile()) {
      onFile(full);
    }
  }
}

/* ══════════════════════════════════════════════════════════════════════════ *
 * Findings
 * ══════════════════════════════════════════════════════════════════════════ */

const blocking = [];   // real violations in live code — fail the build
const parked = [];     // real violations behind a feature flag — reported only
const advisory = [];   // tool-chrome / non-CSS accents — reported only
const allowlisted = []; // hue derived from an allowlisted decorative/status dial
const passes = [];
let contentSkipped = 0;

const recorded = new Set();

function record({ file, line, name, value, hue, dial, kind, why }) {
  // One finding per declaration SITE — a named role beats the generic literal
  // scan, and a value reachable through two var() paths is still one finding.
  const key = `${file}:${line}:${String(value).trim().toLowerCase()}`;
  if (recorded.has(key)) return;
  recorded.add(key);
  const entry = { file, line, name, value, hue, dial, kind, why };
  if (dial && dial in ALLOWLISTED_HUE_DIALS) { allowlisted.push(entry); return; }
  const inBand = hue >= HUE_MIN && hue <= HUE_MAX;
  if (inBand) { passes.push(entry); return; }
  if (kind === 'advisory') advisory.push(entry);
  else if (isParked(file)) parked.push(entry);
  else blocking.push(entry);
}

/* ── (1) design tokens ────────────────────────────────────────────────────── */

function collectTokens(node, out) {
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('$')) continue;
    if (v && typeof v === 'object' && '$value' in v) {
      const varName = v.$extensions?.vewport?.var;
      if (varName) (out.get(varName) ?? out.set(varName, []).get(varName)).push(String(v.$value));
    } else if (v && typeof v === 'object') {
      collectTokens(v, out);
    }
  }
}

function scanTokens() {
  const file = 'design/tokens/vewport.tokens.json';
  const abs = resolve(REPO, file);
  let text;
  try {
    text = readFileSync(abs, 'utf8');
  } catch {
    blocking.push({ file, line: 0, name: '(file)', value: '(missing)', hue: NaN, dial: null, kind: 'missing' });
    return;
  }
  const tokens = JSON.parse(text);
  const vars = new Map();
  collectTokens(tokens, vars);
  const hues = new Map();
  for (const [name, values] of vars) {
    if (!name.startsWith('--hue-')) continue;
    const n = parseFloat(values[0]);
    if (Number.isFinite(n)) hues.set(name, n);
  }
  const ctx = { vars, hues };

  // Locate each token's declaration line by its `"var": "--x"` marker.
  const lineFor = (name) => {
    const at = text.indexOf(`"${name}"`);
    return at === -1 ? 0 : lineOf(text, at);
  };

  // (a) accent hue dials
  for (const dial of ACCENT_HUE_DIALS) {
    for (const value of vars.get(dial) ?? []) {
      const n = parseFloat(value);
      if (!Number.isFinite(n)) continue;
      record({ file, line: lineFor(dial), name: dial, value, hue: n, dial: null, kind: 'dial' });
    }
  }
  // (b) accent-role colours
  for (const [name, values] of vars) {
    if (name.startsWith('--hue-') || !isAccentRole(name)) continue;
    for (const value of values) {
      for (const hit of huesOf(value, ctx)) {
        record({ file, line: lineFor(name), name, value, hue: hit.h, dial: hit.dial, kind: 'token' });
      }
    }
  }
}

/* ── (2) CSS sources ──────────────────────────────────────────────────────── */

const CSS_DECL = /(--[a-zA-Z0-9-]+)\s*:\s*([^;{}]+);/g;

function scanCss(abs) {
  const file = rel(abs);
  const text = maskComments(readFileSync(abs, 'utf8'), { line: false });
  const vars = new Map();
  const hues = new Map();
  const sites = [];

  CSS_DECL.lastIndex = 0;
  let m;
  while ((m = CSS_DECL.exec(text))) {
    const name = m[1];
    const value = m[2].trim();
    if (!vars.has(name)) vars.set(name, []);
    vars.get(name).push(value);
    if (name.startsWith('--hue-')) {
      const n = parseFloat(value);
      if (Number.isFinite(n) && !hues.has(name)) hues.set(name, n);
    }
    sites.push({ name, value, line: lineOf(text, m.index) });
  }
  const ctx = { vars, hues };

  for (const site of sites) {
    if (site.name.startsWith('--hue-')) {
      if (!ACCENT_HUE_DIALS.includes(site.name)) {
        if (site.name in ALLOWLISTED_HUE_DIALS) {
          allowlisted.push({ file, line: site.line, name: site.name, value: site.value, hue: parseFloat(site.value), dial: site.name, kind: 'dial' });
        }
        continue;
      }
      const n = parseFloat(site.value);
      if (!Number.isFinite(n)) continue;
      record({ file, line: site.line, name: site.name, value: site.value, hue: n, dial: null, kind: 'dial' });
      continue;
    }
    if (!isAccentRole(site.name)) continue;
    for (const hit of huesOf(site.value, ctx)) {
      record({ file, line: site.line, name: site.name, value: site.value, hue: hit.h, dial: hit.dial, kind: 'css' });
    }
  }

  // Named AI-purple literals anywhere in the stylesheet, accent-named or not.
  for (const [literal, why] of Object.entries(AI_PURPLE_LITERALS)) {
    const re = new RegExp(literal, 'gi');
    let hit;
    while ((hit = re.exec(text))) {
      const col = hexToOklch(literal);
      record({ file, line: lineOf(text, hit.index), name: '(literal)', value: literal, hue: col.h, dial: null, kind: 'css', why });
    }
  }
}

/* ── (3) TS/TSX + tailwind configs ────────────────────────────────────────── *
 * Accent-named colour constants and `--var: '#hex'` style maps. These are NOT
 * the CSS theme layer, so they are ADVISORY (never blocking) unless they live
 * in a parked app — but they are still reported, because a hard-coded indigo in
 * tool chrome is exactly the drift this gate exists to surface.
 * ------------------------------------------------------------------------- */

const TS_HEX_ASSIGN = /(?:^|[\s({[,])(?:'|")?(--?[\w-]+|[A-Za-z_$][\w$]*)(?:'|")?\s*[:=]\s*(['"`])(#[0-9a-fA-F]{3,8})\2/g;
const TS_SET_PROPERTY = /setProperty\(\s*(['"`])(--[\w-]+)\1\s*,\s*(['"`])(#[0-9a-fA-F]{3,8})\3/g;

function scanTs(abs) {
  const file = rel(abs);
  const text = maskComments(readFileSync(abs, 'utf8'));
  if (isContentColor(file)) {
    TS_HEX_ASSIGN.lastIndex = 0;
    let m;
    while ((m = TS_HEX_ASSIGN.exec(text))) if (isAccentRole(m[1])) contentSkipped++;
    return;
  }
  const ctx = { vars: new Map(), hues: new Map() };
  const seenSites = new Set();

  const consider = (name, value, index) => {
    if (!isAccentRole(name)) return;
    const key = `${index}:${name}`;
    if (seenSites.has(key)) return;
    seenSites.add(key);
    for (const hit of huesOf(value, ctx)) {
      record({ file, line: lineOf(text, index), name, value, hue: hit.h, dial: hit.dial, kind: isParked(file) ? 'ts' : 'advisory' });
    }
  };

  TS_HEX_ASSIGN.lastIndex = 0;
  let m;
  while ((m = TS_HEX_ASSIGN.exec(text))) consider(m[1], m[3], m.index);
  TS_SET_PROPERTY.lastIndex = 0;
  while ((m = TS_SET_PROPERTY.exec(text))) consider(m[2], m[4], m.index);

  // Named AI-purple literals, regardless of the surrounding identifier.
  for (const [literal, why] of Object.entries(AI_PURPLE_LITERALS)) {
    const re = new RegExp(`(['"\`])${literal}\\1`, 'gi');
    let hit;
    while ((hit = re.exec(text))) {
      const col = hexToOklch(literal);
      record({
        file, line: lineOf(text, hit.index), name: '(literal)', value: literal,
        hue: col.h, dial: null, kind: isParked(file) ? 'ts' : 'advisory', why,
      });
    }
  }
}

/* ══════════════════════════════════════════════════════════════════════════ *
 * Run
 * ══════════════════════════════════════════════════════════════════════════ */

runSelfTest({ print: selfTestOnly || verbose });
if (selfTestOnly) process.exit(0);

scanTokens();
for (const root of ['apps', 'packages']) {
  walk(resolve(REPO, root), (abs) => {
    const p = rel(abs);
    if (p.endsWith('.css')) scanCss(abs);
    else if (/\.(ts|tsx)$/.test(p) && !/\.(test|spec)\.tsx?$/.test(p) && !p.includes('/__tests__/')) scanTs(abs);
  });
}

/* ── report ───────────────────────────────────────────────────────────────── */

const BAND = `${HUE_MIN}–${HUE_MAX}`;
/** Role-aware repair instruction — a dial is a number, a colour is a reference. */
const fix = (e) =>
  e.kind === 'dial'
    ? `set ${e.name} to 263 (brand ${BRAND_HEX} = OKLCH H 263.2)`
    : `express the hue as var(--hue-brand) — e.g. oklch(53% 0.205 var(--hue-brand)) — or use the brand blue ${BRAND_HEX} directly`;
const fmt = (e) => `${e.file}:${e.line}  ${e.name}: ${e.value}`;
const detail = (e) => `computed OKLCH hue ${e.hue.toFixed(1)}${e.dial ? ` via ${e.dial}` : ''} — allowed band ${BAND}${e.why ? `. ${e.why}` : ''}`;

console.log(`Vewport brand-hue gate — every accent/brand role must resolve to OKLCH hue ${BAND} (brand ${BRAND_HEX} = H 263.2).`);
console.log(`Scanned: design tokens + apps/**/*.css + packages/**/*.css + apps|packages **/*.ts(x) accent constants.\n`);

if (verbose && passes.length) {
  console.log(`PASSING accent roles (${passes.length}):`);
  for (const e of passes) console.log(`  ✓  ${fmt(e)}  → H ${e.hue.toFixed(1)}${e.dial ? ` via ${e.dial}` : ''}`);
  console.log('');
}

if (blocking.length) {
  console.log(`BLOCKING — off-brand accent hue in live code (${blocking.length}):`);
  for (const e of blocking) {
    console.log(`  ✗  ${fmt(e)}`);
    console.log(`       ${detail(e)}. Fix: ${fix(e)}.`);
  }
  console.log('');
}

if (parked.length) {
  console.log(`PARKED — real violations in a feature-flagged app (${parked.length}); reported, NOT blocking:`);
  for (const e of parked) {
    console.log(`  ⚠  ${fmt(e)}`);
    console.log(`       ${detail(e)}. PARKED: ${PARKED_PATHS.find((p) => e.file.startsWith(p))} ships behind a feature flag (ADR 160). Fix before unparking: ${fix(e)}.`);
  }
  console.log('');
}

if (advisory.length) {
  console.log(`ADVISORY — off-brand accent outside the CSS theme layer (${advisory.length}); reported, NOT blocking:`);
  for (const e of advisory) {
    console.log(`  ·  ${fmt(e)}`);
    console.log(`       ${detail(e)}. Not a CSS theme token, so it cannot be gated — but it renders as chrome. Consider: ${fix(e)}.`);
  }
  console.log('');
}

if (verbose && allowlisted.length) {
  console.log(`ALLOWLISTED — decorative / status hues, out of scope by name (${allowlisted.length}):`);
  for (const e of allowlisted) {
    const why = ALLOWLISTED_HUE_DIALS[e.dial] ?? 'allowlisted';
    console.log(`  ~  ${fmt(e)}  → H ${Number.isFinite(e.hue) ? e.hue.toFixed(1) : '?'} via ${e.dial} — ${why}`);
  }
  console.log('');
}

const summary = [
  `${passes.length} accent role(s) on-brand`,
  `${allowlisted.length} allowlisted (decorative/status)`,
  `${contentSkipped} content colour(s) skipped (per-design/per-widget data)`,
];
console.log(`Summary: ${summary.join(' · ')}.`);

if (blocking.length) {
  console.error(`\n✗ check-brand-hue: ${blocking.length} blocking violation(s) outside OKLCH hue ${BAND}.`);
  process.exit(1);
}
console.log(`\n✓ check-brand-hue: every governed accent/brand role resolves inside OKLCH hue ${BAND}.${parked.length ? ` (${parked.length} parked)` : ''}${advisory.length ? ` (${advisory.length} advisory)` : ''}`);
