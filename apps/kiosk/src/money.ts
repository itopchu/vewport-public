/** Minor-unit exponents for the currencies whose minor unit is not 1/100. */
const MINOR_EXP: Record<string, number> = {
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

/**
 * Format an integer minor-unit amount as a localized currency string, e.g.
 * `formatMinor(250, 'EUR', 'en')` → `€2.50`. Falls back to `<major> <CUR>` if
 * Intl rejects the currency code, so an unexpected POS currency never throws.
 */
export function formatMinor(
  minor: number,
  currency: string,
  locale: string,
): string {
  const exp = MINOR_EXP[currency.toUpperCase()] ?? 2;
  const major = minor / 10 ** exp;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: exp,
      maximumFractionDigits: exp,
    }).format(major);
  } catch {
    return major.toFixed(exp) + ' ' + currency.toUpperCase();
  }
}
