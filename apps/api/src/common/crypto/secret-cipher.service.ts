import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import type { EnvConfig } from '../../config/app.config';

/**
 * Symmetric envelope encryption for at-rest secrets (external stream auth
 * credentials — basic password / bearer token / custom-header value /
 * signing key). AES-256-GCM with a random per-message IV and the GCM auth
 * tag bundled into the envelope so tampering is detected on decrypt.
 *
 * Envelope format (a single base64url-free, '|'-delimited string so it is
 * safe in any text column and trivially parseable):
 *
 *     v1:<base64(iv)>:<base64(tag)>:<base64(ciphertext)>
 *
 *   - `v1`  — format version, so the scheme can be rotated later.
 *   - iv    — 12 random bytes (the GCM standard nonce length).
 *   - tag   — 16-byte GCM authentication tag.
 *   - ct    — the ciphertext.
 *
 * KEY: derived as `sha256(STREAM_SECRET_ENC_KEY)` → a fixed 32-byte AES-256
 * key regardless of the configured string's length. `STREAM_SECRET_ENC_KEY`
 * is OPTIONAL at boot (dev must boot without it). When it is unset, any
 * attempt to `encrypt`/`decrypt` throws a clear `InternalServerError` — so
 * the seam is inert until an operator configures the key, but it never
 * silently stores plaintext.
 *
 * NEVER logs or includes plaintext (or the key) in any error message.
 */
@Injectable()
export class SecretCipher {
  private readonly logger = new Logger(SecretCipher.name);
  private readonly key: Buffer | null;

  private static readonly VERSION = 'v1';
  private static readonly ALGORITHM = 'aes-256-gcm';
  private static readonly IV_BYTES = 12;
  private static readonly TAG_BYTES = 16;

  constructor(config: ConfigService<EnvConfig, true>) {
    const raw = config.get('STREAM_SECRET_ENC_KEY', { infer: true });
    if (raw && raw.length >= 32) {
      // Derive a fixed-length 32-byte key from the configured string so an
      // operator can supply any sufficiently-long passphrase.
      this.key = createHash('sha256').update(raw, 'utf8').digest();
    } else {
      this.key = null;
      this.logger.warn(
        'STREAM_SECRET_ENC_KEY is not configured — external-stream auth ' +
          'secrets cannot be stored or resolved until it is set. The cipher ' +
          'seam is inert (it throws rather than persisting plaintext).',
      );
    }
  }

  /** True when a key is configured and encrypt/decrypt will work. */
  isConfigured(): boolean {
    return this.key !== null;
  }

  private requireKey(): Buffer {
    if (!this.key) {
      // Deliberately generic — never hints at key material.
      throw new InternalServerErrorException(
        'Secret encryption is not configured (STREAM_SECRET_ENC_KEY unset)',
      );
    }
    return this.key;
  }

  /**
   * Encrypt `plaintext` into the `v1:` envelope string. Throws (without ever
   * echoing the plaintext) when no key is configured.
   */
  encrypt(plaintext: string): string {
    const key = this.requireKey();
    const iv = randomBytes(SecretCipher.IV_BYTES);
    const cipher = createCipheriv(SecretCipher.ALGORITHM, key, iv);
    const ct = Buffer.concat([
      cipher.update(Buffer.from(plaintext, 'utf8')),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return (
      SecretCipher.VERSION +
      ':' +
      iv.toString('base64') +
      ':' +
      tag.toString('base64') +
      ':' +
      ct.toString('base64')
    );
  }

  /**
   * Decrypt a `v1:` envelope back to plaintext. Throws on any tamper
   * (GCM tag mismatch), malformed envelope, or missing key — the error
   * message NEVER includes the plaintext or the envelope contents.
   */
  decrypt(envelope: string): string {
    const key = this.requireKey();
    const parts = envelope.split(':');
    if (parts.length !== 4 || parts[0] !== SecretCipher.VERSION) {
      throw new InternalServerErrorException('Malformed secret envelope');
    }
    try {
      const iv = Buffer.from(parts[1], 'base64');
      const tag = Buffer.from(parts[2], 'base64');
      const ct = Buffer.from(parts[3], 'base64');
      if (iv.length !== SecretCipher.IV_BYTES || tag.length !== SecretCipher.TAG_BYTES) {
        throw new Error('bad iv/tag length');
      }
      const decipher = createDecipheriv(SecretCipher.ALGORITHM, key, iv);
      decipher.setAuthTag(tag);
      const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
      return pt.toString('utf8');
    } catch (error: unknown) {
      // Tamper or corruption — log a non-revealing line and rethrow a
      // generic error. Never include the envelope or plaintext.
      const reason = error instanceof Error ? error.message : 'unknown';
      this.logger.warn('Secret decrypt failed (' + reason + ')');
      throw new InternalServerErrorException('Failed to decrypt secret');
    }
  }

  /**
   * Produce a non-reversible preview hint for a secret: the last 4 chars
   * for a secret of length > 4, otherwise `'••••'`. Used to populate the
   * dashboard's `secretHint` so an operator can recognise which credential
   * is stored without it ever being revealed.
   */
  mask(plaintext: string): string {
    if (plaintext.length > 4) {
      return plaintext.slice(-4);
    }
    return '••••';
  }
}
