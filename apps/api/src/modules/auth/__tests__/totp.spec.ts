import 'reflect-metadata';
import {
  base32Encode,
  base32Decode,
  generateTotpSecret,
  totpNow,
  verifyTotp,
  buildOtpauthUri,
  generateRecoveryCodes,
  hashRecoveryCode,
} from '../totp';

// RFC 6238 Appendix B reference vectors (SHA-1, seed ASCII
// "12345678901234567890"). The RFC prints 8 digits; our implementation
// uses the standard 6, i.e. the low 6 of each reference value.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
const RFC_VECTORS: Array<[number, string]> = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
];

describe('totp', () => {
  it('matches the RFC 6238 SHA-1 reference vectors', () => {
    for (const [secs, expected] of RFC_VECTORS) {
      expect(totpNow(RFC_SECRET, secs * 1000)).toBe(expected);
    }
  });

  it('base32 round-trips arbitrary bytes', () => {
    const b = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
  });

  it('generates a 32-char (160-bit) base32 secret', () => {
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
  });

  it('verifies the current code and the ±30s skew window', () => {
    const s = generateTotpSecret();
    const t = 1_700_000_000_000;
    expect(verifyTotp(s, totpNow(s, t), t)).toBe(true);
    expect(verifyTotp(s, totpNow(s, t - 30_000), t)).toBe(true); // prev step
    expect(verifyTotp(s, totpNow(s, t + 30_000), t)).toBe(true); // next step
  });

  it('rejects a code two steps away and malformed input', () => {
    const s = generateTotpSecret();
    const t = 1_700_000_000_000;
    expect(verifyTotp(s, totpNow(s, t - 90_000), t)).toBe(false);
    expect(verifyTotp(s, '12345', t)).toBe(false);
    expect(verifyTotp(s, 'abcdef', t)).toBe(false);
    expect(verifyTotp(s, '', t)).toBe(false);
  });

  it('builds a spec-compliant otpauth URI', () => {
    const uri = buildOtpauthUri({
      secretBase32: 'JBSWY3DPEHPK3PXP',
      accountEmail: 'demo@vewport.local',
      issuer: 'Vewport',
    });
    expect(uri).toContain('otpauth://totp/');
    expect(uri).toContain('secret=JBSWY3DPEHPK3PXP');
    expect(uri).toContain('issuer=Vewport');
    expect(uri).toContain('digits=6');
    expect(uri).toContain('period=30');
  });

  it('recovery codes are 128-bit grouped base32 and round-trip', () => {
    const { plain, hashes } = generateRecoveryCodes(10);
    expect(plain).toHaveLength(10);
    expect(hashes).toHaveLength(10);
    expect(new Set(hashes).size).toBe(10);
    for (const c of plain) {
      // 26 base32 chars (128 bits) grouped in 4s with dashes for readability.
      expect(c).toMatch(/^[A-Z2-7]{4}(?:-[A-Z2-7]{2,4})+$/);
      expect(c.replace(/-/g, '')).toMatch(/^[A-Z2-7]{26}$/);
    }
    const c = plain[0]!;
    expect(hashRecoveryCode(c)).toBe(hashes[0]);
    // Case/dash/space-insensitive so user entry is forgiving.
    expect(hashRecoveryCode(c.toLowerCase().replace(/-/g, ' '))).toBe(hashes[0]);
  });
});
