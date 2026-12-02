/**
 * Generates apps/web/messages/_manifest.json — a single, machine-readable
 * "what needs translating" reference for community translators and tools
 * (Crowdin/Weblate/Lokalise-style). For every key it lists the English
 * source, its namespace, and any ICU placeholders/constructs that MUST be
 * preserved. Namespace descriptions come from namespace-descriptions.json.
 *
 *   node scripts/i18n/build-manifest.mjs        # or: pnpm i18n:manifest
 *
 * Regenerate whenever en.json changes. The manifest is committed so the
 * reference is browsable on GitHub without running anything.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MESSAGES_DIR,
  SOURCE_LOCALE,
  localeCodes,
  loadLocale,
  flatten,
  extractArgs,
} from './icu-args.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Display names for the locales we ship. Add a row when adding a locale. */
const LOCALE_NAMES = {
  en: { englishName: 'English', nativeName: 'English' },
  de: { englishName: 'German', nativeName: 'Deutsch' },
  es: { englishName: 'Spanish', nativeName: 'Español' },
  fr: { englishName: 'French', nativeName: 'Français' },
  it: { englishName: 'Italian', nativeName: 'Italiano' },
  nl: { englishName: 'Dutch', nativeName: 'Nederlands' },
  pl: { englishName: 'Polish', nativeName: 'Polski' },
  pt: { englishName: 'Portuguese', nativeName: 'Português' },
  ru: { englishName: 'Russian', nativeName: 'Русский' },
  tr: { englishName: 'Turkish', nativeName: 'Türkçe' },
};

const descriptions = JSON.parse(
  fs.readFileSync(path.join(HERE, 'namespace-descriptions.json'), 'utf8'),
);

const source = flatten(loadLocale(SOURCE_LOCALE));
const keyPaths = Object.keys(source).sort();

// keys: full source + preserved-placeholder metadata
const keys = {};
const namespaceCounts = {};
for (const key of keyPaths) {
  const ns = key.split('.')[0];
  namespaceCounts[ns] = (namespaceCounts[ns] ?? 0) + 1;
  const { args, types } = extractArgs(source[key]);
  const entry = { ns, en: source[key] };
  if (args.length) entry.args = args;
  if (types.length) entry.icu = types;
  keys[key] = entry;
}

// namespaces: description + count (warn on any gap so descriptions stay complete)
const namespaces = {};
const missingDescriptions = [];
for (const ns of Object.keys(namespaceCounts).sort()) {
  const description = descriptions[ns];
  if (!description) missingDescriptions.push(ns);
  namespaces[ns] = { description: description ?? '(needs a description)', keyCount: namespaceCounts[ns] };
}

// locales present on disk + their display names
const locales = localeCodes().map((code) => {
  const names = LOCALE_NAMES[code] ?? { englishName: code, nativeName: code };
  return { code, ...names, ...(code === SOURCE_LOCALE ? { source: true } : {}) };
});

const manifest = {
  $note: 'GENERATED — do not edit by hand. Regenerate with `pnpm i18n:manifest`. Contributor guide: apps/web/messages/TRANSLATING.md',
  sourceLocale: SOURCE_LOCALE,
  totalKeys: keyPaths.length,
  totalNamespaces: Object.keys(namespaces).length,
  icuRules:
    'Translate ONLY the human-readable text. Keep every {placeholder} (e.g. {error}, {name}) byte-for-byte. For {arg, plural, …} / {arg, select, …} keep the arg name, the keyword, and every branch keyword (=1, one, other, …); translate only the words inside each branch and keep the literal # that prints the number.',
  parityRule:
    'Every locale must have exactly the same set of keys as the source, and each key must use the same placeholder/ICU args. Validate with `pnpm i18n:check`.',
  locales,
  namespaces,
  keys,
};

const outPath = path.join(MESSAGES_DIR, '_manifest.json');
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log(`Wrote ${path.relative(process.cwd(), outPath)}`);
console.log(`  ${keyPaths.length} keys across ${Object.keys(namespaces).length} namespaces, ${locales.length} locales.`);
const withPlaceholders = Object.values(keys).filter((k) => k.args).length;
console.log(`  ${withPlaceholders} keys carry placeholders/ICU that must be preserved.`);
if (missingDescriptions.length) {
  console.warn(`  ⚠ namespaces missing a description: ${missingDescriptions.join(', ')}`);
}
