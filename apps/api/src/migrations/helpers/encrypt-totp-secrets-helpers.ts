import { SecretCipher } from '../../common/crypto/secret-cipher.service';

type CipherConfig = ConstructorParameters<typeof SecretCipher>[0];

/**
 * Helpers for migration 1723800000000-EncryptTotpSecretsAtRest. They live in
 * this subdirectory — NOT in the migration file — because TypeORM's loader
 * instantiates EVERY export of a file matched by the `migrations/*` glob as a
 * migration class, which would execute these at load time. The subdirectory is
 * outside the single-level glob, keeping them importable and unit-testable.
 */

/**
 * Idempotency filter for the backfill: a row needs sealing only when it holds
 * a non-empty value that is NOT already a SecretCipher `v1:` envelope. Sealed
 * rows and NULLs are skipped, so a re-run touches 0 rows.
 */
export function needsTotpSeal(stored: string | null): stored is string {
  return (
    typeof stored === 'string' && stored.length > 0 && !stored.startsWith('v1:')
  );
}

/**
 * Construct the SAME cipher the runtime uses, directly from the environment
 * (migrations run outside Nest DI — mirror of the shim in secret-cipher.spec).
 * Throws with an operator-actionable message when plaintext rows demand a key
 * that is not configured; callers invoke this ONLY when such rows exist, so
 * fresh installs / self-host upgrades without 2FA users pass with no key.
 */
export function requireMigrationCipher(
  env: NodeJS.ProcessEnv = process.env,
): SecretCipher {
  const cipher = new SecretCipher({
    get: () => env.STREAM_SECRET_ENC_KEY,
  } as unknown as CipherConfig);
  if (!cipher.isConfigured()) {
    throw new Error(
      'EncryptTotpSecretsAtRest1723800000000: plaintext TOTP secrets exist ' +
        'but STREAM_SECRET_ENC_KEY is unset (or shorter than 32 chars). Set ' +
        'STREAM_SECRET_ENC_KEY (e.g. `openssl rand -hex 32`) on the api ' +
        'service and re-run the migration.',
    );
  }
  return cipher;
}
