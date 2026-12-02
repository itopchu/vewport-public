import 'reflect-metadata';
import {
  needsTotpSeal,
  requireMigrationCipher,
} from '../helpers/encrypt-totp-secrets-helpers';

/**
 * Unit coverage for migration 1723800000000's backfill logic (the repo has no
 * live-Postgres migration-test harness, so the exported helpers carry the
 * testable invariants):
 *
 *   - IDEMPOTENCY: only non-empty, non-`v1:` values are selected for sealing —
 *     a re-run over already-sealed rows touches 0 of them;
 *   - KEY RULE: the cipher is demanded only when plaintext rows exist, and a
 *     missing/short STREAM_SECRET_ENC_KEY throws an operator-actionable error
 *     instead of leaving rows unencrypted.
 */
describe('EncryptTotpSecretsAtRest1723800000000 — backfill helpers', () => {
  describe('needsTotpSeal (idempotency filter)', () => {
    it('selects a plaintext base32 seed', () => {
      expect(needsTotpSeal('JBSWY3DPEHPK3PXP')).toBe(true);
    });

    it('skips an already-sealed v1: envelope (re-run = 0 changes)', () => {
      expect(needsTotpSeal('v1:aXY=:dGFn:Y3Q=')).toBe(false);
    });

    it('skips NULL and empty values', () => {
      expect(needsTotpSeal(null)).toBe(false);
      expect(needsTotpSeal('')).toBe(false);
    });
  });

  describe('requireMigrationCipher (key rule)', () => {
    it('throws an operator-actionable error when the key is unset', () => {
      expect(() => requireMigrationCipher({})).toThrow(/STREAM_SECRET_ENC_KEY/);
    });

    it('throws when the key is shorter than 32 chars (cipher refuses it)', () => {
      expect(() =>
        requireMigrationCipher({ STREAM_SECRET_ENC_KEY: 'too-short' }),
      ).toThrow(/STREAM_SECRET_ENC_KEY/);
    });

    it('yields a working cipher when the key is set — seal filter then skips its output', () => {
      const cipher = requireMigrationCipher({
        STREAM_SECRET_ENC_KEY: 'migration-spec-enc-key-0123456789abcdef',
      });
      const sealed = cipher.encrypt('JBSWY3DPEHPK3PXP');
      expect(sealed.startsWith('v1:')).toBe(true);
      expect(cipher.decrypt(sealed)).toBe('JBSWY3DPEHPK3PXP');
      // The freshly sealed value is exactly what a re-run must NOT touch.
      expect(needsTotpSeal(sealed)).toBe(false);
    });
  });
});
