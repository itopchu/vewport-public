import 'reflect-metadata';
import { ForbiddenException, Logger } from '@nestjs/common';
import type { Request } from 'express';
import {
  BillingPlan,
  ScreenOrientation,
  ScreenStatus,
  type PlanLimitError,
} from '@vewport/shared-types';
import { Screen } from '../../screens/entities/screen.entity';
import { PlayerApiController } from '../player-api.controller';
import { createLegacyScreenPairingFixture } from './legacy-screen-pairing.fixture';

/**
 * ADR 172 — adopt-on-pair on the LEGACY `POST /v1/player/pair` exchange path.
 *
 * The contract under test mirrors the ScreensService.completeBind coverage in
 * `screens.service.confirm-binding.spec.ts`:
 *  - pairing a device to a SAMPLE screen flips `isSample` to false in the SAME
 *    save as the token mint (the quota loophole and the Clear-samples footgun
 *    both require a persisted sample-with-token row, which can no longer be
 *    created), and the adoption is logged (screen id + org, no token material);
 *  - the adoption passes the SAME pair-time quota gate as a fresh pair — an
 *    at-cap org is refused with the structured PlanLimitError and NOTHING is
 *    written (the screen stays a sample);
 *  - pairing a REAL screen is byte-for-byte unchanged (no adoption log).
 */
describe('PlayerApiController.pair — ADR 172 adopt-on-pair', () => {
  const ORG = 'org-1';
  const SCREEN_ID = '44444444-4444-4444-8444-444444444444';

  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? SCREEN_ID;
    s.organizationId = overrides.organizationId ?? ORG;
    s.name = overrides.name ?? 'Lobby display';
    s.slug = overrides.slug ?? 'lobby-display';
    s.orientation = overrides.orientation ?? ScreenOrientation.LANDSCAPE;
    s.resolutionW = overrides.resolutionW ?? 1920;
    s.resolutionH = overrides.resolutionH ?? 1080;
    s.status = overrides.status ?? ScreenStatus.PAIRING;
    s.enabled = overrides.enabled ?? true;
    s.isSample = overrides.isSample ?? false;
    s.tokenHash = overrides.tokenHash ?? null;
    s.tokenIssuedAt = overrides.tokenIssuedAt ?? null;
    s.createdByUserId = overrides.createdByUserId ?? null;
    s.lastIp = overrides.lastIp ?? null;
    s.userAgent = overrides.userAgent ?? null;
    s.metadata = overrides.metadata ?? {};
    return s;
  }

  function makeController(
    screen: Screen,
    opts: {
      /** Defaults to an always-pass quota gate. */
      screenQuota?: Record<string, jest.Mock>;
    } = {},
  ): {
    controller: PlayerApiController;
    saveMock: jest.Mock;
    screenQuota: Record<string, jest.Mock>;
  } {
    const screenQuota = opts.screenQuota ?? { assertCanPairWithinQuota: jest.fn(async () => undefined) };
    // Exercise the actual controller/service handoff with synthetic repositories.
    const fixture = createLegacyScreenPairingFixture({ screen, issuerId: 'user-1', quota: screenQuota });
    const saveMock = jest.spyOn(fixture.repository, 'save') as unknown as jest.Mock;
    return { controller: fixture.controller, saveMock, screenQuota };
  }

  function makeReq(): Request {
    return {
      headers: { 'user-agent': 'vewport-player/1.0' },
      ip: '203.0.113.7',
    } as unknown as Request;
  }

  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    logSpy.mockRestore();
  });

  function loggedLines(): string[] {
    return logSpy.mock.calls.map((args: unknown[]) => String(args[0]));
  }

  it('pairing a SAMPLE screen flips isSample to false in the SAME save as the token mint, and logs the adoption', async () => {
    const sample = buildScreen({ isSample: true });
    const { controller, saveMock, screenQuota } = makeController(sample);

    const result = await controller.pair(makeReq(), { code: 'ABC234' });

    expect(result.success).toBe(true);
    expect(result.data.token).toMatch(/\S/);
    // The quota gate ran inside the mint transaction, before the save.
    expect(screenQuota.assertCanPairWithinQuota).toHaveBeenCalledTimes(1);
    // ONE save carries the promotion AND the mint together.
    expect(saveMock).toHaveBeenCalledTimes(1);
    const saved = saveMock.mock.calls[0][0] as Screen;
    expect(saved.isSample).toBe(false);
    expect(saved.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.createdByUserId).toBe('user-1');
    // The adoption is logged with screen id + org and NO token material.
    const adoptionLine = loggedLines().find((l) =>
      l.includes('event=screen_sample_adopted_on_pair'),
    );
    expect(adoptionLine).toBeDefined();
    expect(adoptionLine).toContain('screen_id=' + sample.id);
    expect(adoptionLine).toContain('org_id=' + ORG);
    expect(adoptionLine).not.toContain(String(saved.tokenHash));
    expect(adoptionLine).not.toContain(result.data.token);
  });

  it('an at-cap org is REFUSED when its sample screen pairs — adoption never bypasses the paired-display quota', async () => {
    const sample = buildScreen({ isSample: true });
    const planLimit: PlanLimitError = {
      code: 'PLAN_LIMIT_EXCEEDED',
      limit: 1,
      current: 1,
      plan: BillingPlan.FREE,
      kind: 'screens',
      upgradePath: '/billing?suggested=starter',
    };
    const screenQuota = {
      assertCanPairWithinQuota: jest.fn(async () => {
        throw new ForbiddenException(planLimit);
      }),
    };
    const { controller, saveMock } = makeController(sample, { screenQuota });

    await expect(
      controller.pair(makeReq(), { code: 'ABC234' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // The refusal writes nothing: the screen is STILL an unpaired sample.
    expect(saveMock).not.toHaveBeenCalled();
    expect(sample.isSample).toBe(true);
    expect(sample.tokenHash).toBeNull();
    expect(
      loggedLines().some((l) => l.includes('event=screen_sample_adopted_on_pair')),
    ).toBe(false);
  });

  it('pairing a REAL screen is unchanged — token minted, no adoption log', async () => {
    const real = buildScreen({ isSample: false });
    const { controller, saveMock } = makeController(real);

    const result = await controller.pair(makeReq(), { code: 'ABC234' });

    expect(result.success).toBe(true);
    expect(saveMock).toHaveBeenCalledTimes(1);
    const saved = saveMock.mock.calls[0][0] as Screen;
    expect(saved.isSample).toBe(false);
    expect(saved.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      loggedLines().some((l) => l.includes('event=screen_sample_adopted_on_pair')),
    ).toBe(false);
  });
});
