import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { SecretCipher } from '../../common/crypto/secret-cipher.service';
import { verifyTotp } from './totp';

/**
 * At-rest sealing for RFC-6238 TOTP seeds (ADR 164 deferred finding).
 *
 * The seed IS a long-lived shared secret: anyone who reads it can mint valid
 * codes forever, so it must never sit in the database in the clear. Both
 * identity paths — tenant `users.totp_secret` and platform
 * `admin_users.totp_secret` — persist through THESE helpers so there is
 * exactly one sealing implementation, mirroring how both share the raw
 * `totp` helpers.
 *
 * Storage format is the {@link SecretCipher} `v1:` AES-256-GCM envelope
 * (key = sha256(STREAM_SECRET_ENC_KEY)). Rows written before migration
 * 1723800000000 backfilled may still hold the bare base32 seed; reads fall
 * back to plaintext so legacy rows keep verifying, and the backfill (or the
 * next enrollment) converges them.
 *
 * Failure posture:
 *   - WRITE with no key configured → throw. A box without the key must never
 *     silently store a new plaintext seed.
 *   - READ that fails to decrypt (tampered row / wrong key) → null, which the
 *     verify wrapper turns into "incorrect code". Fail closed, never a 500,
 *     and never any seed material in logs.
 */

/** SecretCipher envelope marker — a stored value with this prefix is sealed. */
export const TOTP_SEAL_PREFIX = 'v1:';

const logger = new Logger('TotpSecretStorage');

/**
 * Encrypt a plaintext base32 TOTP seed for persistence. Throws a typed 503
 * (logged, without the seed) when the cipher has no key — enrollment is
 * unavailable rather than degrading to plaintext-at-rest.
 */
export function sealTotpSecret(cipher: SecretCipher, plain: string): string {
  if (!cipher.isConfigured()) {
    logger.error(
      'Refusing to persist a new TOTP seed: STREAM_SECRET_ENC_KEY is unset ' +
        '(or shorter than 32 chars), so the seed cannot be encrypted at rest. ' +
        'Configure the key to re-enable two-factor enrollment.',
    );
    throw new ServiceUnavailableException(
      'Two-factor enrollment is temporarily unavailable',
    );
  }
  return cipher.encrypt(plain);
}

/**
 * Resolve a stored `totp_secret` value back to the plaintext base32 seed.
 * Legacy plaintext rows pass through untouched; a sealed row that fails to
 * decrypt yields `null` (fail closed) — the error is logged with its stack
 * but never with the envelope or any seed material.
 */
export function readTotpSecret(cipher: SecretCipher, stored: string): string | null {
  if (!stored.startsWith(TOTP_SEAL_PREFIX)) {
    // Pre-backfill plaintext row — verify as-is so existing 2FA users are
    // never locked out by the encryption rollout.
    return stored;
  }
  try {
    return cipher.decrypt(stored);
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error(
      'Failed to unseal a stored TOTP seed (tampered row or wrong ' +
        'STREAM_SECRET_ENC_KEY); treating the submitted code as incorrect: ' +
        err.message,
      err.stack,
    );
    return null;
  }
}

/**
 * Verify a submitted 6-digit code against a stored (sealed or legacy
 * plaintext) seed. An unreadable seed verifies as FALSE — the caller's
 * ordinary "incorrect authentication code" path — so a tampered row or a
 * rotated key can never turn a login attempt into a 500.
 */
export function verifyStoredTotp(
  cipher: SecretCipher,
  stored: string,
  code: string,
): boolean {
  const plain = readTotpSecret(cipher, stored);
  if (plain === null) {
    return false;
  }
  return verifyTotp(plain, code);
}
