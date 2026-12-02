import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import {
  RECORDER_TOKEN_TTL_SEC,
  RecorderTokenService,
} from '../recorder-token.service';

/**
 * Screen-capture (SA-16 / ST-11) — the recorder grant is the security
 * boundary that lets a headless page load a screen's content WITHOUT a real
 * device token. These tests pin: a minted token round-trips to its claims; a
 * tampered payload/signature is rejected; an expired grant is rejected; and a
 * non-recorder (opaque device) token is not mistaken for one.
 */
describe('RecorderTokenService', () => {
  const SECRET = 'unit-test-jwt-secret-at-least-32-characters-long';
  const SCREEN = 'screen-aaaa';
  const ORG = 'org-bbbb';

  function makeService(): RecorderTokenService {
    const config = {
      get: jest.fn((key: keyof EnvConfig) => (key === 'JWT_SECRET' ? SECRET : undefined)),
    } as unknown as ConfigService<EnvConfig, true>;
    return new RecorderTokenService(config);
  }

  it('mints a token that round-trips to its claims', () => {
    const svc = makeService();
    const token = svc.mint(SCREEN, ORG);
    expect(svc.isRecorderToken(token)).toBe(true);

    const claims = svc.verify(token);
    expect(claims).not.toBeNull();
    expect(claims!.cap).toBe('recorder');
    expect(claims!.screenId).toBe(SCREEN);
    expect(claims!.orgId).toBe(ORG);
    // Expiry is ~TTL in the future.
    const now = Math.floor(Date.now() / 1000);
    expect(claims!.exp).toBeGreaterThan(now);
    expect(claims!.exp).toBeLessThanOrEqual(now + RECORDER_TOKEN_TTL_SEC + 1);
  });

  it('rejects a token signed with a different secret (tampered signature)', () => {
    const minted = makeService().mint(SCREEN, ORG);
    // A fresh service with a different secret must not verify it.
    const other = new RecorderTokenService({
      get: jest.fn(() => 'a-totally-different-secret-also-32-characters'),
    } as unknown as ConfigService<EnvConfig, true>);
    expect(other.verify(minted)).toBeNull();
  });

  it('rejects a token with a mutated payload', () => {
    const svc = makeService();
    const token = svc.mint(SCREEN, ORG);
    const parts = token.split('.');
    parts[1] = Buffer.from(
      JSON.stringify({ cap: 'recorder', screenId: 'other', orgId: ORG, exp: 9_999_999_999 }),
      'utf8',
    ).toString('base64url');
    expect(svc.verify(parts.join('.'))).toBeNull();
  });

  it('rejects an expired grant', () => {
    const svc = makeService();
    jest.spyOn(Date, 'now').mockReturnValue(1_000_000_000_000);
    const token = svc.mint(SCREEN, ORG);
    // Jump well past the TTL window.
    jest
      .spyOn(Date, 'now')
      .mockReturnValue(1_000_000_000_000 + (RECORDER_TOKEN_TTL_SEC + 60) * 1000);
    expect(svc.verify(token)).toBeNull();
    jest.restoreAllMocks();
  });

  it('does not treat an opaque device token as a recorder token', () => {
    const svc = makeService();
    expect(svc.isRecorderToken('rawscreentoken-base64url-43-chars-xxxxxxxxxxx')).toBe(false);
    expect(svc.verify('rawscreentoken-base64url-43-chars-xxxxxxxxxxx')).toBeNull();
  });
});
