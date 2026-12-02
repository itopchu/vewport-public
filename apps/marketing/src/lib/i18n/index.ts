import { en } from './messages/en';
import { nl } from './messages/nl';
import { de } from './messages/de';
import { fr } from './messages/fr';
import { es } from './messages/es';
import { it } from './messages/it';
import { pt } from './messages/pt';
import { pl } from './messages/pl';
import { ru } from './messages/ru';
import { tr } from './messages/tr';
import type { Locale } from './config';

/**
 * Recursively widen string-literal leaves of T to plain `string`,
 * preserving structure. We use this to derive Messages from `typeof en`
 * so the SHAPE is enforced (every nested key in en must exist in every
 * locale) but the CONTENTS are free to differ. Numbers, booleans,
 * tuples, and function signatures are preserved as-is.
 */
type WidenLiterals<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends boolean
      ? boolean
      : T extends readonly (infer U)[]
        ? readonly WidenLiterals<U>[]
        : T extends (...args: infer A) => infer R
          ? (...args: A) => R
          : { [K in keyof T]: WidenLiterals<T[K]> };

/**
 * The Messages type is structurally derived from the English catalog —
 * any locale catalog that doesn't match it shape-for-shape fails type-
 * checking (enforced by the `Record<Locale, Messages>` annotation on
 * CATALOGS below). This is the only mechanism enforcing parity.
 */
export type Messages = WidenLiterals<typeof en>;

/**
 * Per-locale catalogs. Every locale has a real translated catalog;
 * Slavic locales (pl, ru) are best-effort translations pending a native
 * review pass — still complete and shape-valid, so the site is fully
 * usable in all locales today.
 */
const CATALOGS: Record<Locale, Messages> = {
  en,
  nl,
  de,
  fr,
  es,
  it,
  pt,
  pl,
  ru,
  tr,
};

/**
 * Walk the canonical English shape and fill each leaf from the locale
 * catalog, falling back to English for anything nullish. Tuples and the
 * `copyright` function are taken wholesale from the locale when present.
 *
 * Catalogs are already compile-time-complete (typed `Messages`), so this
 * is defence-in-depth: a future partial edit, a hand-merge mistake, or a
 * `null` slipping into a catalog can never produce an `undefined` leaf
 * that crashes a render/prerender. The marketing site must NEVER crash
 * on a missing string — it degrades to English instead.
 */
function fill<T>(base: T, over: unknown): T {
  if (over === null || over === undefined) return base;
  if (Array.isArray(base) || typeof base === 'function') {
    return (over as T) ?? base;
  }
  if (typeof base === 'object') {
    const out: Record<string, unknown> = {};
    const src = over as Record<string, unknown> | undefined;
    for (const k of Object.keys(base as Record<string, unknown>)) {
      out[k] = fill((base as Record<string, unknown>)[k], src?.[k]);
    }
    return out as T;
  }
  return (over as T) ?? base;
}

export function getMessages(locale: Locale): Messages {
  return fill(en as Messages, CATALOGS[locale]);
}

export type { Locale } from './config';
export {
  LOCALES,
  DEFAULT_LOCALE,
  LOCALE_LABELS,
  isLocale,
  matchLocale,
  localizedHref,
} from './config';
