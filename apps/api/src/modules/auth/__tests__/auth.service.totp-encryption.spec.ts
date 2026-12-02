import 'reflect-metadata';
import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import { AuthService } from '../auth.service';
import { SecretCipher } from '../../../common/crypto/secret-cipher.service';
import { generateTotpSecret, totpNow } from '../totp';
import { sealTotpSecret } from '../totp-secret-storage';
import { makeFakeRedis } from './fake-redis';

type CipherConfig = ConstructorParameters<typeof SecretCipher>[0];

function cipherWithKey(key?: string): SecretCipher {
  return new SecretCipher({ get: () => key } as unknown as CipherConfig);
}

/** Same derivation the service applies to JWT_SECRET (see totp-challenge-key.spec). */
function challengeSecret(jwtSecret: string): string {
  return crypto
    .createHmac('sha256', jwtSecret)
    .update('vewport/totp-challenge/v1')
    .digest('hex');
}

const JWT_SECRET = 'test-secret';
const ENC_KEY = 'auth-totp-spec-enc-key-0123456789abcdef';
const USER_ID = 'user-1';

/**
 * ADR 164 — tenant identity path: TOTP seeds sealed at rest end-to-end
 * through AuthService. Companion to totp-secret-storage.spec (helper-level)
 * and the AdminAuthService sealed-at-rest block (platform path).
 */
describe('AuthService — TOTP seed sealed at rest (ADR 164)', () => {
  function makeSvc(opts: {
    cipher: SecretCipher;
    storedTotpSecret?: string | null;
    totpEnabled?: boolean;
  }): { svc: AuthService; setTotpSecret: jest.Mock } {
    const user = {
      id: USER_ID,
      email: '2fa@example.com',
      firstName: 'A',
      lastName: 'B',
      systemRole: 'user',
      deletedAt: null,
      disabledAt: null,
      totpEnabled: opts.totpEnabled ?? true,
      totpSecret: opts.storedTotpSecret ?? null,
      totpRecoveryCodes: null,
      tokenVersion: 0,
    };
    const setTotpSecret = jest.fn(async () => undefined);
    const users = {
      findById: jest.fn(async () => user),
      findByEmail: jest.fn(async () => user),
      updateLastLogin: jest.fn(async () => undefined),
      setTotpSecret,
      setTotpEnabled: jest.fn(async () => undefined),
    };
    const config = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'JWT_SECRET':
            return JWT_SECRET;
          case 'JWT_EXPIRES_IN':
            return '15m';
          case 'JWT_REFRESH_EXPIRES_IN':
            return '7d';
          case 'APP_URL':
            return 'https://app.example.com';
          default:
            return '';
        }
      }),
    };
    const refreshRepo = {
      create: jest.fn((input: Record<string, unknown>) => ({ ...input })),
      save: jest.fn(async (entity: Record<string, unknown>) => ({
        ...entity,
        id: 'refresh-1',
      })),
    };
    const svc = new AuthService(
      config as never, // config
      {} as never, // dataSource
      users as never, // users
      { listForUser: jest.fn(async () => []) } as never, // orgs
      {} as never, // mail
      refreshRepo as never, // refreshRepo
      {} as never, // members
      {} as never, // referrals
      {} as never, // oauthIdentities
      {} as never, // sites
      { scheduleAlert: jest.fn() } as never, // loginAlerts
      {} as never, // passwordHistory
      makeFakeRedis().redis, // redis (2FA attempt budget / challenge single-use)
      opts.cipher, // secretCipher — REAL, per-test key posture
    );
    return { svc, setTotpSecret };
  }

  function challengeFor(jti = 'jti-' + Math.random().toString(16).slice(2)): string {
    return jwt.sign({ sub: USER_ID, purpose: 'totp', jti }, challengeSecret(JWT_SECRET), {
      algorithm: 'HS256',
      expiresIn: '5m',
    });
  }

  it('enrollment persists a v1: envelope — never the plaintext seed — while the response still carries the QR plaintext', async () => {
    const cipher = cipherWithKey(ENC_KEY);
    const { svc, setTotpSecret } = makeSvc({ cipher, totpEnabled: false });

    const enrollment = await svc.beginTotpEnrollment(USER_ID);
    expect(setTotpSecret).toHaveBeenCalledTimes(1);
    const stored = setTotpSecret.mock.calls[0]![1] as string;
    expect(stored.startsWith('v1:')).toBe(true);
    expect(stored).not.toContain(enrollment.secret);
    // Sealed value decrypts back to exactly the seed handed to the user.
    expect(cipher.decrypt(stored)).toBe(enrollment.secret);
    // The one-time response keeps the plaintext for the otpauth:// QR.
    expect(enrollment.otpauthUri).toContain(enrollment.secret);
  });

  it('activateTotp verifies the code against the SEALED stored row', async () => {
    const cipher = cipherWithKey(ENC_KEY);
    const seed = generateTotpSecret();
    const { svc } = makeSvc({
      cipher,
      totpEnabled: false,
      storedTotpSecret: sealTotpSecret(cipher, seed),
    });
    await expect(svc.activateTotp(USER_ID, totpNow(seed))).resolves.toBeUndefined();
    await expect(svc.activateTotp(USER_ID, '000000')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('a SEALED row completes the 2FA login challenge', async () => {
    const cipher = cipherWithKey(ENC_KEY);
    const seed = generateTotpSecret();
    const { svc } = makeSvc({
      cipher,
      storedTotpSecret: sealTotpSecret(cipher, seed),
    });
    const session = await svc.completeTotpChallenge(challengeFor(), totpNow(seed));
    expect(session.accessToken).toBeTruthy();
  });

  it('a LEGACY plaintext row still completes the 2FA login challenge — even with NO key configured', async () => {
    const seed = generateTotpSecret();
    const { svc } = makeSvc({
      cipher: cipherWithKey(undefined), // keyless box
      storedTotpSecret: seed, // pre-backfill plaintext row
    });
    const session = await svc.completeTotpChallenge(challengeFor(), totpNow(seed));
    expect(session.accessToken).toBeTruthy();
  });

  it('fails CLOSED on enrollment when the cipher has no key: typed 503, nothing persisted', async () => {
    const { svc, setTotpSecret } = makeSvc({
      cipher: cipherWithKey(undefined),
      totpEnabled: false,
    });
    await expect(svc.beginTotpEnrollment(USER_ID)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(setTotpSecret).not.toHaveBeenCalled();
  });

  it('treats a TAMPERED v1: row as an incorrect code (401) — never a 500 to the client', async () => {
    const cipher = cipherWithKey(ENC_KEY);
    const seed = generateTotpSecret();
    const sealed = sealTotpSecret(cipher, seed);
    const parts = sealed.split(':');
    const ct = Buffer.from(parts[3], 'base64');
    ct[0] ^= 0xff;
    const tampered = [parts[0], parts[1], parts[2], ct.toString('base64')].join(':');

    const { svc } = makeSvc({ cipher, storedTotpSecret: tampered });
    // Even the CORRECT code is refused — the row is unreadable, so the login
    // fails closed on the ordinary incorrect-code path.
    await expect(
      svc.completeTotpChallenge(challengeFor(), totpNow(seed)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
