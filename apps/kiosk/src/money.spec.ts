import { describe, expect, it } from 'vitest';
import { formatMinor } from './money';

describe('formatMinor', () => {
  it('formats a standard 1/100 minor currency (EUR)', () => {
    // €2.50 — assert the numeric part to stay symbol/locale-agnostic.
    expect(formatMinor(250, 'EUR', 'en')).toContain('2.50');
  });

  it('uses zero fraction digits for a 0-exponent currency (JPY)', () => {
    const out = formatMinor(250, 'JPY', 'en');
    expect(out).toContain('250');
    expect(out).not.toMatch(/250[.,]\d/); // no minor-unit decimals
  });

  it('uses three fraction digits for a 3-exponent currency (BHD)', () => {
    expect(formatMinor(1234, 'BHD', 'en')).toContain('1.234');
  });

  it('is case-insensitive on the currency code', () => {
    expect(formatMinor(250, 'eur', 'en')).toContain('2.50');
  });

  it('falls back to "<major> <CUR>" for a malformed currency code instead of throwing', () => {
    // Intl rejects a code that is not 3 letters → the catch path formats a
    // plain "<major> <CODE>" string rather than throwing.
    expect(formatMinor(500, 'BADCODE', 'en')).toBe('5.00 BADCODE');
  });
});
