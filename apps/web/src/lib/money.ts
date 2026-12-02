/**
 * Money formatting for the integer MINOR-unit + ISO-4217 representation the
 * kiosk layer uses everywhere (see `packages/shared-types/src/kiosk.ts`). Never
 * a float on the wire; we divide by the currency's minor-unit exponent only at
 * the render edge.
 */

/**
 * Currencies whose minor unit is NOT 1/100. The kiosk currency picker only
 * offers 2-decimal currencies today, but a POS connector could sync a catalog
 * in any currency, so map the common exceptions rather than assuming `/100`.
 */
const MINOR_UNIT_EXPONENT: Record<string, number> = {
  JPY: 0,
  KRW: 0,
  VND: 0,
  CLP: 0,
  ISK: 0,
  HUF: 0,
  BHD: 3,
  KWD: 3,
  OMR: 3,
  TND: 3,
};

function exponentFor(currency: string): number {
  return MINOR_UNIT_EXPONENT[currency.toUpperCase()] ?? 2;
}

/**
 * Format an integer minor-unit amount as a localized currency string, e.g.
 * `formatMinor(250, 'EUR', 'en')` → `€2.50`. Falls back to a plain
 * `<major> <CURRENCY>` string if `Intl` rejects the currency code (so an
 * unexpected POS currency never throws in the UI).
 */
export function formatMinor(
  minor: number,
  currency: string,
  locale: string,
): string {
  const exp = exponentFor(currency);
  const major = minor / 10 ** exp;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: exp,
      maximumFractionDigits: exp,
    }).format(major);
  } catch {
    return `${major.toFixed(exp)} ${currency.toUpperCase()}`;
  }
}
