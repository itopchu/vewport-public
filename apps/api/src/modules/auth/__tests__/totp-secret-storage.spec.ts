import 'reflect-metadata';
import { ServiceUnavailableException } from '@nestjs/common';
import { SecretCipher } from '../../../common/crypto/secret-cipher.service';
import {
  readTotpSecret,
  sealTotpSecret,
  verifyStoredTotp,
} from '../totp-secret-storage';
import { generateTotpSecret, totpNow } from '../totp';

type CipherConfig = ConstructorParameters<typeof SecretCipher>[0];

function cipherWithKey(key?: string): SecretCipher {
  return new SecretCipher({ get: () => key } as unknown as CipherConfig);
}

const KEY = 'totp-storage-spec-enc-key-0123456789abcdef';

/**
 * ADR 164 deferred finding — TOTP seeds encrypted at rest. These tests pin
 * the single sealing implementation both identity paths (tenant AuthService,
 * platform AdminAuthService) share:
 *
 *   - writes seal into the SecretCipher `v1:` envelope, and FAIL CLOSED
 *     (typed throw) when no key is configured — never a plaintext seed;
 *   - reads fall back to legacy plaintext rows (pre-backfill) verbatim;
 *   - an unreadable sealed row (tamper / wrong key) verifies as FALSE —
 *     the ordinary incorrect-code path, never an exception to the caller.
 */
describe('totp-secret-storage', () => {
  it('seals to a v1: envelope that round-trips back to the seed', () => {
    const cipher = cipherWithKey(KEY);
    const seed = generateTotpSecret();
    const sealed = sealTotpSecret(cipher, seed);
    expect(sealed.startsWith('v1:')).toBe(true);
    expect(sealed).not.toContain(seed);
    expect(readTotpSecret(cipher, sealed)).toBe(seed);
  });

  it('verifies a current code against a SEALED stored value', () => {
    const cipher = cipherWithKey(KEY);
    const seed = generateTotpSecret();
    const sealed = sealTotpSecret(cipher, seed);
    expect(verifyStoredTotp(cipher, sealed, totpNow(seed))).toBe(true);
    expect(verifyStoredTotp(cipher, sealed, '000000')).toBe(false);
  });

  it('passes a LEGACY plaintext row through untouched (pre-backfill rows keep verifying)', () => {
    const cipher = cipherWithKey(KEY);
    const seed = generateTotpSecret();
    expect(readTotpSecret(cipher, seed)).toBe(seed);
    expect(verifyStoredTotp(cipher, seed, totpNow(seed))).toBe(true);
  });

  it('legacy plaintext rows verify even with NO key configured (reads never demand the cipher)', () => {
    const cipher = cipherWithKey(undefined);
    const seed = generateTotpSecret();
    expect(verifyStoredTotp(cipher, seed, totpNow(seed))).toBe(true);
  });

  it('fails CLOSED on seal when no key is configured: typed 503, never plaintext out', () => {
    const cipher = cipherWithKey(undefined);
    expect(() => sealTotpSecret(cipher, generateTotpSecret())).toThrow(
      ServiceUnavailableException,
    );
  });

  it('treats a TAMPERED envelope as unreadable → null / false, without throwing', () => {
    const cipher = cipherWithKey(KEY);
    const seed = generateTotpSecret();
    const sealed = sealTotpSecret(cipher, seed);
    const parts = sealed.split(':');
    const ct = Buffer.from(parts[3], 'base64');
    ct[0] ^= 0xff;
    const tampered = [parts[0], parts[1], parts[2], ct.toString('base64')].join(':');
    expect(readTotpSecret(cipher, tampered)).toBeNull();
    expect(verifyStoredTotp(cipher, tampered, totpNow(seed))).toBe(false);
  });

  it('treats a sealed row as unreadable when the key is WRONG (rotation) → false, no throw', () => {
    const sealed = sealTotpSecret(cipherWithKey(KEY), generateTotpSecret());
    const rotated = cipherWithKey('a-different-32+char-key-9876543210zyxwvu');
    expect(readTotpSecret(rotated, sealed)).toBeNull();
    expect(verifyStoredTotp(rotated, sealed, '123456')).toBe(false);
  });
});
