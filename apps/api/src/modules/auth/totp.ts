import * as crypto from 'crypto';

/**
 * RFC 6238 (TOTP) over RFC 4226 (HOTP), SHA-1, 6 digits, 30s step.
 *
 * Hand-rolled on Node's `crypto` rather than pulling `otplib` — the API
 * container installs with `--frozen-lockfile`, so a vetted ~60-line
 * standards implementation (unit-tested against the RFC test vectors) is
 * the lower-risk, dependency-free choice. Authenticator apps (Google
 * Authenticator, 1Password, Authy, …) all implement the same defaults.
 */

const STEP_SECONDS = 30;
const DIGITS = 6;
const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 encode (no padding) — the secret format authenticators expect. */
export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += B32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error('Invalid base32 character');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Generate a fresh base32 TOTP secret (20 random bytes → 160-bit, RFC-recommended). */
export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

function hotp(secret: Buffer, counter: number): string {
  const buf = Buffer.alloc(8);
  // 64-bit big-endian counter. Bitwise ops are 32-bit in JS, so split.
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter % 0x100000000, 4);
  const hmac = crypto.createHmac('sha1', secret).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return (binary % 10 ** DIGITS).toString().padStart(DIGITS, '0');
}

/** The current TOTP code for a base32 secret (mainly for tests/tooling). */
export function totpNow(secretBase32: string, atMs: number = Date.now()): string {
  const counter = Math.floor(atMs / 1000 / STEP_SECONDS);
  return hotp(base32Decode(secretBase32), counter);
}

/**
 * Verify a user-supplied 6-digit code with a ±1 step (±30s) skew window
 * so a slightly out-of-sync device still works without widening the
 * brute-force surface. Constant-ish: we always check the full window.
 */
export function verifyTotp(
  secretBase32: string,
  token: string,
  atMs: number = Date.now(),
): boolean {
  const code = token.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) {
    return false;
  }
  const secret = base32Decode(secretBase32);
  const counter = Math.floor(atMs / 1000 / STEP_SECONDS);
  let ok = false;
  for (let w = -1; w <= 1; w += 1) {
    // Compare every candidate (no early return) to avoid leaking which
    // window matched via timing.
    if (crypto.timingSafeEqual(Buffer.from(hotp(secret, counter + w)), Buffer.from(code))) {
      ok = true;
    }
  }
  return ok;
}

/** Build the `otpauth://` URI authenticator apps consume (also rendered as a QR by the web). */
export function buildOtpauthUri(params: {
  secretBase32: string;
  accountEmail: string;
  issuer: string;
}): string {
  const label = encodeURIComponent(`${params.issuer}:${params.accountEmail}`);
  const q = new URLSearchParams({
    secret: params.secretBase32,
    issuer: params.issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${q.toString()}`;
}

/**
 * One-time recovery codes for when the authenticator device is lost.
 * Returns the plaintext codes (shown to the user exactly once) plus the
 * sha256 hashes to persist — codes are never stored in the clear.
 *
 * Entropy: each code is 128 random bits (16 bytes) rendered as RFC 4648 base32
 * (26 chars), grouped in 4s with dashes for transcription. At 128 bits the
 * single-SHA-256 preimage space is computationally infeasible to exhaust —
 * offline brute force and rainbow tables are both defeated without a per-code
 * salt — so the stored-hash shape is unchanged (no migration; existing codes
 * keep working until a user regenerates). The prior 40-bit code was
 * offline-crackable against this fast hash.
 */
export function generateRecoveryCodes(count = 10): {
  plain: string[];
  hashes: string[];
} {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const code = groupBase32(base32Encode(crypto.randomBytes(16)));
    plain.push(code);
    hashes.push(hashRecoveryCode(code));
  }
  return { plain, hashes };
}

/** Split a base32 string into dash-joined groups of 4 for readable transcription. */
function groupBase32(encoded: string): string {
  return (encoded.match(/.{1,4}/g) ?? [encoded]).join('-');
}

export function hashRecoveryCode(code: string): string {
  return crypto
    .createHash('sha256')
    .update(code.replace(/[\s-]/g, '').toLowerCase())
    .digest('hex');
}
