import 'reflect-metadata';
import { InternalServerErrorException } from '@nestjs/common';
import { SecretCipher } from '../secret-cipher.service';

type CipherConfig = ConstructorParameters<typeof SecretCipher>[0];

function cipherWithKey(key?: string): SecretCipher {
  return new SecretCipher({ get: () => key } as unknown as CipherConfig);
}

const KEY = 'unit-test-stream-secret-key-0123456789abcdef';

describe('SecretCipher', () => {
  it('round-trips plaintext through encrypt → decrypt', () => {
    const cipher = cipherWithKey(KEY);
    const plaintext = 'super-secret-bearer-token-xyz';
    const envelope = cipher.encrypt(plaintext);
    // Ciphertext must NOT contain the plaintext anywhere.
    expect(envelope).not.toContain(plaintext);
    expect(envelope.startsWith('v1:')).toBe(true);
    expect(cipher.decrypt(envelope)).toBe(plaintext);
  });

  it('produces a different envelope each time (random IV)', () => {
    const cipher = cipherWithKey(KEY);
    const a = cipher.encrypt('same-value');
    const b = cipher.encrypt('same-value');
    expect(a).not.toBe(b);
    expect(cipher.decrypt(a)).toBe('same-value');
    expect(cipher.decrypt(b)).toBe('same-value');
  });

  it('throws on a tampered envelope without revealing the plaintext', () => {
    const cipher = cipherWithKey(KEY);
    const envelope = cipher.encrypt('topsecret');
    const parts = envelope.split(':');
    // Flip a byte in the ciphertext segment → GCM tag mismatch.
    const ctBuf = Buffer.from(parts[3], 'base64');
    ctBuf[0] ^= 0xff;
    const tampered = [parts[0], parts[1], parts[2], ctBuf.toString('base64')].join(':');
    let thrown: unknown = null;
    try {
      cipher.decrypt(tampered);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(InternalServerErrorException);
    expect(String((thrown as Error).message)).not.toContain('topsecret');
  });

  it('masks to last 4 chars (or •••• for short secrets)', () => {
    const cipher = cipherWithKey(KEY);
    expect(cipher.mask('abcdef1234')).toBe('1234');
    expect(cipher.mask('ab')).toBe('••••');
  });

  it('is inert when no key is configured (throws, never persists plaintext)', () => {
    const cipher = cipherWithKey(undefined);
    expect(cipher.isConfigured()).toBe(false);
    expect(() => cipher.encrypt('x')).toThrow(InternalServerErrorException);
    expect(() => cipher.decrypt('v1:a:b:c')).toThrow(InternalServerErrorException);
  });
});
