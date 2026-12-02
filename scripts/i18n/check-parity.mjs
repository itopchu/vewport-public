/**
 * Validates community translations against the English source. For every
 * locale (or just the ones passed as args) it checks:
 *   1. KEY PARITY      — exactly the same set of keys as en.json (no missing,
 *                        no extra).
 *   2. PLACEHOLDER PARITY — each key uses the same ICU args (e.g. {error},
 *                        {count}) and the same ICU constructs (plural/select)
 *                        as the source, so a translation can't silently drop
 *                        or rename a placeholder.
 *   3. VALID JSON / non-empty leaves.
 *
 *   node scripts/i18n/check-parity.mjs          # all locales   (pnpm i18n:check)
 *   node scripts/i18n/check-parity.mjs nl tr    # just these
 *
 * Exits non-zero (CI-friendly) if any locale fails.
 */

import {
  SOURCE_LOCALE,
  localeCodes,
  loadLocale,
  flatten,
  extractArgs,
} from './icu-args.mjs';

const requested = process.argv.slice(2);
const source = flatten(loadLocale(SOURCE_LOCALE));
const sourceKeys = Object.keys(source);
const sourceKeySet = new Set(sourceKeys);
const sourceArgs = new Map(
  sourceKeys.map((k) => {
    const { args, types } = extractArgs(source[k]);
    return [k, { args: args.join(','), types: types.join(',') }];
  }),
);

const targets = (requested.length ? requested : localeCodes()).filter(
  (c) => c !== SOURCE_LOCALE,
);

let failed = 0;
const SAMPLE = 10;

for (const code of targets) {
  const target = flatten(loadLocale(code));
  const targetKeys = Object.keys(target);
  const targetKeySet = new Set(targetKeys);

  const missing = sourceKeys.filter((k) => !targetKeySet.has(k));
  const extra = targetKeys.filter((k) => !sourceKeySet.has(k));
  const empty = targetKeys.filter(
    (k) => typeof target[k] === 'string' && target[k].trim() === '',
  );
  const placeholderMismatch = [];
  for (const k of targetKeys) {
    if (!sourceArgs.has(k)) continue;
    const expected = sourceArgs.get(k);
    const { args, types } = extractArgs(target[k]);
    if (args.join(',') !== expected.args || types.join(',') !== expected.types) {
      placeholderMismatch.push(
        `${k}  (source args[${expected.args}] icu[${expected.types}] → got args[${args.join(',')}] icu[${types.join(',')}])`,
      );
    }
  }

  const problems =
    missing.length + extra.length + empty.length + placeholderMismatch.length;
  if (problems === 0) {
    console.log(`✓ ${code}  — ${targetKeys.length} keys, parity + placeholders OK`);
    continue;
  }

  failed++;
  console.log(`✗ ${code}  — ${problems} problem(s):`);
  if (missing.length) {
    console.log(`    missing ${missing.length} key(s): ${missing.slice(0, SAMPLE).join(', ')}${missing.length > SAMPLE ? ' …' : ''}`);
  }
  if (extra.length) {
    console.log(`    extra ${extra.length} key(s): ${extra.slice(0, SAMPLE).join(', ')}${extra.length > SAMPLE ? ' …' : ''}`);
  }
  if (empty.length) {
    console.log(`    empty ${empty.length} value(s): ${empty.slice(0, SAMPLE).join(', ')}${empty.length > SAMPLE ? ' …' : ''}`);
  }
  if (placeholderMismatch.length) {
    console.log(`    placeholder/ICU mismatch ${placeholderMismatch.length}:`);
    for (const line of placeholderMismatch.slice(0, SAMPLE)) console.log(`      - ${line}`);
    if (placeholderMismatch.length > SAMPLE) console.log('      …');
  }
}

console.log(
  failed === 0
    ? `\nAll ${targets.length} locale(s) at parity with ${SOURCE_LOCALE} (${sourceKeys.length} keys).`
    : `\n${failed} locale(s) FAILED — fix the above before submitting.`,
);
process.exit(failed === 0 ? 0 : 1);
