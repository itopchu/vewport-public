import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import type { EnvConfig } from '../../../config/app.config';
import { PreviewTokenService } from '../preview-token.service';

/**
 * Unit tests for {@link PreviewTokenService} — the Session 7.2 Track B
 * HS256-style time-limited TURN credential issuer.
 *
 * Coturn validates `--static-auth-secret` credentials by reproducing
 * the same HMAC over the username; if these tests pass, Coturn will
 * accept the credentials we mint here. The reference recipe is:
 *
 *   username   = `${expiresAt}:${userId}`
 *   credential = base64(HMAC-SHA1(username, secret))   // STANDARD base64
 */

type ConfigSubset = Partial<Pick<
  EnvConfig,
  | 'TURN_AUTH_SECRET'
  | 'TURN_TTL_SECONDS'
  | 'TURN_URLS'
  | 'WEBRTC_ICE_SERVERS'
>>;

function makeConfig(values: ConfigSubset): ConfigService<EnvConfig, true> {
  return {
    get: <K extends keyof EnvConfig>(key: K): EnvConfig[K] | undefined =>
      values[key as keyof ConfigSubset] as EnvConfig[K] | undefined,
  } as unknown as ConfigService<EnvConfig, true>;
}

describe('PreviewTokenService', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('issues an HMAC-SHA1 credential matching the Coturn static-auth-secret recipe', () => {
    // Pin Date.now() so the username (which embeds expiresAt) is
    // deterministic — otherwise we'd race the wall clock.
    jest.useFakeTimers().setSystemTime(new Date('2026-04-25T12:00:00Z'));
    const now = Math.floor(Date.now() / 1000);

    const svc = new PreviewTokenService(
      makeConfig({
        TURN_AUTH_SECRET: 'test-secret',
        TURN_TTL_SECONDS: 3600,
        TURN_URLS: 'turn:turn.example.com:3478?transport=udp',
      }),
    );

    const cred = svc.issueTurnCredential('user-1');
    expect(cred).not.toBeNull();
    if (!cred) return;

    const expectedExpiry = now + 3600;
    const expectedUsername = expectedExpiry + ':user-1';
    const expectedCredential = createHmac('sha1', 'test-secret')
      .update(expectedUsername)
      .digest('base64');

    expect(cred.username).toBe(expectedUsername);
    expect(cred.credential).toBe(expectedCredential);
    expect(cred.ttlSeconds).toBe(3600);
    expect(cred.expiresAt).toBe(expectedExpiry);
    expect(cred.urls).toEqual(['turn:turn.example.com:3478?transport=udp']);

    // The credential MUST be standard base64 (not base64url). Coturn
    // rejects URL-safe encoding outright. Sanity-check by guarding
    // against the URL-safe alphabet.
    expect(cred.credential).not.toMatch(/[-_]/);
  });

  it('sets expiresAt to floor(Date.now() / 1000) + TTL_SECONDS', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-04-25T12:34:56.789Z'));
    const now = Math.floor(Date.now() / 1000);

    const svc = new PreviewTokenService(
      makeConfig({
        TURN_AUTH_SECRET: 'secret',
        TURN_TTL_SECONDS: 3600,
        TURN_URLS: 'turn:turn.example.com:3478',
      }),
    );

    const cred = svc.issueTurnCredential('user-2');
    expect(cred).not.toBeNull();
    expect(cred?.expiresAt).toBe(now + 3600);

    // Bump the clock 10s and confirm the new credential's expiry
    // shifts by the same delta — the offset is purely additive.
    jest.advanceTimersByTime(10_000);
    const cred2 = svc.issueTurnCredential('user-2');
    expect(cred2?.expiresAt).toBe(now + 10 + 3600);
  });

  it('getEffectiveIceServers includes both STUN and TURN when TURN_AUTH_SECRET is set', () => {
    const svc = new PreviewTokenService(
      makeConfig({
        WEBRTC_ICE_SERVERS: '[{"urls":"stun:stun.l.google.com:19302"}]',
        TURN_AUTH_SECRET: 'secret',
        TURN_TTL_SECONDS: 3600,
        TURN_URLS:
          'turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp',
      }),
    );

    const config = svc.getEffectiveIceServers('user-3');
    expect(config.iceServers).toHaveLength(2);

    // First entry is the parsed STUN — preserved verbatim from env.
    const stun = config.iceServers[0];
    expect(stun?.urls).toBe('stun:stun.l.google.com:19302');
    expect(stun?.username).toBeUndefined();
    expect(stun?.credential).toBeUndefined();

    // Second entry is the freshly minted TURN — both transports
    // surface as a urls[] array, with a username + credential.
    const turn = config.iceServers[1];
    expect(turn?.urls).toEqual([
      'turn:turn.example.com:3478?transport=udp',
      'turn:turn.example.com:3478?transport=tcp',
    ]);
    expect(typeof turn?.username).toBe('string');
    expect(typeof turn?.credential).toBe('string');
    expect(turn?.username).toMatch(/^\d+:user-3$/);

    // turnExpiresAt mirrors the issued credential so the client can
    // schedule a re-fetch slightly before expiry.
    expect(config.turnExpiresAt).not.toBeNull();
    expect(typeof config.turnExpiresAt).toBe('number');
  });

  it('returns STUN-only with turnExpiresAt=null when TURN_AUTH_SECRET is unset', () => {
    const svc = new PreviewTokenService(
      makeConfig({
        WEBRTC_ICE_SERVERS: '[{"urls":"stun:stun.l.google.com:19302"}]',
        TURN_TTL_SECONDS: 3600,
        TURN_URLS: 'turn:turn.example.com:3478',
        // TURN_AUTH_SECRET intentionally omitted — STUN-only fallback.
      }),
    );

    const config = svc.getEffectiveIceServers('user-4');
    expect(config.iceServers).toHaveLength(1);
    expect(config.iceServers[0]?.urls).toBe('stun:stun.l.google.com:19302');
    expect(config.iceServers[0]?.username).toBeUndefined();
    expect(config.iceServers[0]?.credential).toBeUndefined();
    expect(config.turnExpiresAt).toBeNull();

    // issueTurnCredential() also returns null in this configuration —
    // callers can branch on the return value rather than parsing
    // the iceServers array.
    expect(svc.issueTurnCredential('user-4')).toBeNull();
  });
});
