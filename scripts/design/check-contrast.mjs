#!/usr/bin/env node
/**
 * check-contrast.mjs — WCAG 2.2 contrast report for the semantic text/fill
 * pairs in design/tokens/vewport.tokens.json (dark + light themes).
 *
 * It resolves each token's value (following var() aliases, the hue dials and
 * `color-mix(in oklch, A P%, B)`), composites any translucent fill over the
 * backdrop surface it is declared against, converts to sRGB and computes the
 * relative-luminance contrast ratio, reporting PASS/FAIL against AA (4.5:1
 * normal text).
 *
 * Translucent tone pairs (the status badges/pills) are checked HERE, statically.
 * There is no runtime contrast gate in this repo — anything this script cannot
 * resolve is reported as a FAILURE, never silently skipped.
 *
 * Advisory by default (exit 0). Pass --strict to exit 1 on any sub-AA pair.
 * Node ESM, built-ins only.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const AA = 4.5;
const strict = process.argv.includes('--strict');
const tokens = JSON.parse(readFileSync(resolve(REPO, 'design/tokens/vewport.tokens.json'), 'utf8'));

function collect(node, out) {
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('$')) continue;
    if (v && typeof v === 'object' && '$value' in v) {
      const varName = v.$extensions?.vewport?.var;
      if (varName) out[varName] = String(v.$value);
    } else if (v && typeof v === 'object') {
      collect(v, out);
    }
  }
}

const hue = {};
collect(tokens.hue, hue);
const baseVars = {};
for (const key of ['hue', 'primitive', 'effect', 'foundation']) if (tokens[key]) collect(tokens[key], baseVars);
const darkVars = { ...baseVars };
collect(tokens.semantic, darkVars);
collect(tokens.alias, darkVars);
const lightVars = { ...baseVars };
collect(tokens.semanticLight, lightVars);
collect(tokens.alias, lightVars);

/* ------------------------------------------------------------------ *
 * Color model
 * A resolved color is { L, C, h, alpha, hueMissing } in OKLCH.
 * `hueMissing` marks an achromatic / fully transparent color whose hue must
 * be carried from the other side of a mix (CSS Color 4 missing components).
 * ------------------------------------------------------------------ */

function oklchToLinearRgb(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  const R = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const G = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const B = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [R, G, B].map((x) => Math.min(1, Math.max(0, x)));
}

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
  return { L, C, h, alpha: 1, hueMissing: C < 1e-6 };
}

const encodeGamma = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const decodeGamma = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

/** OKLCH color -> gamma-encoded sRGB channels + alpha (what a browser paints). */
function toSrgb(color) {
  const [r, g, b] = oklchToLinearRgb(color.L, color.C, color.hueMissing ? 0 : color.h);
  return { r: encodeGamma(r), g: encodeGamma(g), b: encodeGamma(b), a: color.alpha };
}

/** Source-over compositing, done in gamma-encoded sRGB like the browser does. */
function composite(fg, bg) {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const ch = (f, b) => (f * fg.a + b * bg.a * (1 - fg.a)) / a;
  return { r: ch(fg.r, bg.r), g: ch(fg.g, bg.g), b: ch(fg.b, bg.b), a };
}

/** WCAG 2.2 relative luminance from gamma-encoded sRGB. */
const luminance = ({ r, g, b }) => 0.2126 * decodeGamma(r) + 0.7152 * decodeGamma(g) + 0.0722 * decodeGamma(b);

function ratio(fg, bg) {
  const a = luminance(fg) + 0.05;
  const b = luminance(bg) + 0.05;
  return a > b ? a / b : b / a;
}

/* ------------------------------------------------------------------ *
 * Value parsing
 * ------------------------------------------------------------------ */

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

/** Pull a trailing `<number>%` off a color-mix component: "var(--x) 16%" -> [ "var(--x)", 0.16 ]. */
function splitPercentage(component) {
  const m = component.match(/^(.*?)\s+([\d.]+)%$/);
  if (m) return [m[1].trim(), parseFloat(m[2]) / 100];
  const lead = component.match(/^([\d.]+)%\s+(.*)$/);
  if (lead) return [lead[2].trim(), parseFloat(lead[1]) / 100];
  return [component, null];
}

const NAMED = {
  transparent: { L: 0, C: 0, h: 0, alpha: 0, hueMissing: true },
  white: { L: 1, C: 0, h: 0, alpha: 1, hueMissing: true },
  black: { L: 0, C: 0, h: 0, alpha: 1, hueMissing: true },
};

function parseHex(value) {
  const m = value.match(/^#([0-9a-f]{3,8})$/i);
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join('');
  if (hex.length !== 6 && hex.length !== 8) return null;
  const n = (i) => parseInt(hex.slice(i, i + 2), 16) / 255;
  const color = linearRgbToOklch([decodeGamma(n(0)), decodeGamma(n(2)), decodeGamma(n(4))]);
  color.alpha = hex.length === 8 ? n(6) : 1;
  return color;
}

/**
 * CSS Color 5 `color-mix(in oklch, A p%, B q%)`, premultiplied by alpha with
 * hue interpolated on the shortest arc and carried across missing components.
 */
function mixOklch(a, pA, b, pB) {
  if (pA == null && pB == null) { pA = 0.5; pB = 0.5; }
  else if (pA == null) pA = 1 - pB;
  else if (pB == null) pB = 1 - pA;
  const sum = pA + pB;
  if (sum <= 0) return null;
  let alphaMultiplier = 1;
  if (sum !== 1) {
    if (sum < 1) alphaMultiplier = sum;
    pA /= sum;
    pB /= sum;
  }

  const alpha = pA * a.alpha + pB * b.alpha;
  const aMissing = a.hueMissing || a.alpha === 0;
  const bMissing = b.hueMissing || b.alpha === 0;

  let h;
  let hueMissing = false;
  if (aMissing && bMissing) { h = 0; hueMissing = true; }
  else if (aMissing) h = b.h;
  else if (bMissing) h = a.h;
  else {
    let d = b.h - a.h;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    h = (a.h + pB * d + 360) % 360;
  }

  if (alpha === 0) return { L: 0, C: 0, h, alpha: 0, hueMissing: true };
  // Premultiplied interpolation of the non-hue coordinates.
  const L = (pA * a.L * a.alpha + pB * b.L * b.alpha) / alpha;
  const C = (pA * a.C * a.alpha + pB * b.C * b.alpha) / alpha;
  return { L, C, h, alpha: alpha * alphaMultiplier, hueMissing: hueMissing || C < 1e-6 };
}

function resolveColor(value, vars, depth = 0) {
  if (value == null || depth > 12) return null;
  value = String(value).trim();

  const v = value.match(/^var\((--[\w-]+)\)$/);
  if (v) return resolveColor(vars[v[1]], vars, depth + 1);

  const named = NAMED[value.toLowerCase()];
  if (named) return { ...named };

  const hex = parseHex(value);
  if (hex) return hex;

  const okl = value.match(
    /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+(var\(--[\w-]+\)|[\d.]+(?:deg)?)\s*(?:\/\s*([\d.]+%?)\s*)?\)$/i,
  );
  if (okl) {
    let L = parseFloat(okl[1]);
    if (okl[2] === '%' || L > 1) L = L / 100;
    const C = parseFloat(okl[3]);
    let h = okl[4].trim();
    const hv = h.match(/^var\((--[\w-]+)\)$/);
    if (hv) h = hue[hv[1]] ?? vars[hv[1]];
    const hDeg = parseFloat(h);
    let alpha = 1;
    if (okl[5]) alpha = okl[5].endsWith('%') ? parseFloat(okl[5]) / 100 : parseFloat(okl[5]);
    if (!Number.isFinite(hDeg)) return null;
    return { L, C, h: hDeg, alpha, hueMissing: C < 1e-6 };
  }

  const mix = value.match(/^color-mix\(\s*(.+)\s*\)$/i);
  if (mix) {
    const parts = splitTopLevel(mix[1]);
    if (parts.length !== 3) return null;
    const space = parts[0].replace(/^in\s+/i, '').trim().toLowerCase();
    if (space !== 'oklch') return null; // only the space this design system uses
    const [rawA, pA] = splitPercentage(parts[1]);
    const [rawB, pB] = splitPercentage(parts[2]);
    const a = resolveColor(rawA, vars, depth + 1);
    const b = resolveColor(rawB, vars, depth + 1);
    if (!a || !b) return null;
    return mixOklch(a, pA, b, pB);
  }

  return null; // unknown syntax — reported as a failure, never silently skipped
}

/* ------------------------------------------------------------------ *
 * Pairs under test
 * A pair is [foreground, fill] or [foreground, fill, backdrop]. The backdrop
 * is REQUIRED whenever the fill is translucent (the tone pairs), because a
 * color-mix over transparent only has a real contrast ratio once composited.
 * ------------------------------------------------------------------ */

const PAIRS = [
  ['--text-1', '--surface-base'], ['--text-1', '--surface-1'], ['--text-1', '--surface-2'], ['--text-1', '--surface-3'],
  ['--text-2', '--surface-base'], ['--text-2', '--surface-1'], ['--text-2', '--surface-2'], ['--text-2', '--surface-3'],
  ['--text-3', '--surface-base'], ['--text-3', '--surface-1'], ['--text-3', '--surface-2'], ['--text-3', '--surface-3'],
  ['--accent-text', '--surface-base'], ['--accent-text', '--surface-1'], ['--accent-text', '--surface-2'],
  ['--text-on-brand', '--accent'],
  ['--danger-on', '--danger'],

  // Translucent status tones — badges/pills. Checked over the two surfaces they
  // actually render on: cards (--surface-1) and nested rows/panels (--surface-2,
  // the worst case in both themes).
  ['--tone-neutral-fg', '--tone-neutral-bg', '--surface-1'],
  ['--tone-neutral-fg', '--tone-neutral-bg', '--surface-2'],
  ['--tone-brand-fg', '--tone-brand-bg', '--surface-1'],
  ['--tone-brand-fg', '--tone-brand-bg', '--surface-2'],
  ['--tone-success-fg', '--tone-success-bg', '--surface-1'],
  ['--tone-success-fg', '--tone-success-bg', '--surface-2'],
  ['--tone-warning-fg', '--tone-warning-bg', '--surface-1'],
  ['--tone-warning-fg', '--tone-warning-bg', '--surface-2'],
  ['--tone-error-fg', '--tone-error-bg', '--surface-1'],
  ['--tone-error-fg', '--tone-error-bg', '--surface-2'],
  ['--tone-info-fg', '--tone-info-bg', '--surface-1'],
  ['--tone-info-fg', '--tone-info-bg', '--surface-2'],

  // Sidebar active row — translucent accent fill over the sidebar background.
  ['--sidebar-item-active-fg', '--sidebar-item-active-bg', '--sidebar-bg'],
  ['--sidebar-section-label', '--sidebar-bg'],
  ['--sidebar-item', '--sidebar-bg'],
];

let failures = 0;
for (const [theme, vars] of [['dark', darkVars], ['light', lightVars]]) {
  console.log(`\n${theme.toUpperCase()} theme — semantic pairs (AA = ${AA}:1)`);
  for (const [fgVar, bgVar, backdropVar] of PAIRS) {
    const label = `${fgVar} on ${bgVar}${backdropVar ? ` over ${backdropVar}` : ''}`;
    const fgColor = resolveColor(vars[fgVar], vars);
    const bgColor = resolveColor(vars[bgVar], vars);
    const backdropColor = backdropVar ? resolveColor(vars[backdropVar], vars) : null;

    if (!fgColor || !bgColor || (backdropVar && !backdropColor)) {
      failures++;
      console.log(`  ✗  ${label} — UNRESOLVED (cannot be verified)`);
      continue;
    }

    let bg = toSrgb(bgColor);
    if (backdropColor) bg = composite(bg, toSrgb(backdropColor));
    if (bg.a < 0.999) {
      failures++;
      console.log(`  ✗  ${label} — translucent fill with no opaque backdrop declared`);
      continue;
    }

    let fg = toSrgb(fgColor);
    if (fg.a < 0.999) fg = composite(fg, bg);

    const r = ratio(fg, bg);
    const ok = r >= AA;
    if (!ok) failures++;
    console.log(`  ${ok ? '✓' : '✗'}  ${label} — ${r.toFixed(2)}:1`);
  }
}

console.log('');
if (failures > 0) {
  console.log(`${failures} pair(s) below AA (${AA}:1) or unverifiable.`);
  if (strict) process.exit(1);
  console.log('(advisory — not failing the build; run with --strict to enforce.)');
} else {
  console.log('✓ All semantic text/fill pairs meet WCAG 2.2 AA (4.5:1), tone pairs included.');
}
