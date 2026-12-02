import { describe, expect, it } from 'vitest';
import { extractCode } from '../PairingScanner';

/**
 * `extractCode` resolves every QR payload shape the scanner can meet:
 *  - the claim deep link the player QR encodes since the phone-claim flow
 *    (`<portal>/claim?code=XXXXXX`) — the `code=` param is authoritative;
 *  - the legacy bare-code payload;
 *  - free text an operator pastes into the manual tab's clipboard path.
 * The param must win over incidental 6-char alphabet runs elsewhere in a URL
 * (hostnames like `screens.example.com` contain the valid run "SCREEN").
 */
describe('PairingScanner extractCode', () => {
  it('extracts the code from a claim deep link', () => {
    expect(extractCode('https://app.vewport.com/claim?code=A2B3CD')).toBe(
      'A2B3CD',
    );
  });

  it('prefers the code= param over a 6-char run in the hostname', () => {
    expect(
      extractCode('https://screens.example.com/claim?code=X7Y8Z9'),
    ).toBe('X7Y8Z9');
  });

  it('is case-insensitive on the param name and value', () => {
    expect(extractCode('https://app.vewport.com/claim?CODE=a2b3cd')).toBe(
      'A2B3CD',
    );
  });

  it('reads the param after other query params', () => {
    expect(
      extractCode('https://app.vewport.com/claim?utm=x&code=A2B3CD'),
    ).toBe('A2B3CD');
  });

  it('falls back to the bare 6-char pattern for legacy payloads', () => {
    expect(extractCode('A2B3CD')).toBe('A2B3CD');
    expect(extractCode('pair code: A2B3CD please')).toBe('A2B3CD');
  });

  it('rejects a code= param of the wrong length instead of truncating it', () => {
    // 7 valid chars after code= — not a valid code; the guard must not
    // silently take the first 6. The bare-pattern fallback still runs and
    // (correctly) finds no standalone 6-char run either, since the run is 7.
    expect(extractCode('https://x.test/claim?code=A2B3CDE')).toBeNull();
  });

  it('returns null when nothing code-like is present', () => {
    expect(extractCode('https://app.vewport.com/claim')).toBeNull();
    expect(extractCode('hello world')).toBeNull();
  });
});
