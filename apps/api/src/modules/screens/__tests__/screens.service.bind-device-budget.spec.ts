import 'reflect-metadata';
import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Targeted unit tests for the pairing-redesign P1.5 per-code attempt budget on
 * the device-bind path (`bindDevice` → `pairDevice`). A failed bind on a bad
 * code increments the per-code budget; once it is exhausted the live code is
 * invalidated and the bind is rejected with 429 instead of the usual 400. The
 * budget is driven entirely off the SUBMITTED code (no IP), so it is the same
 * counter regardless of which dashboard/IP submits.
 */
describe('ScreensService.bindDevice — P1.5 per-code attempt budget', () => {
  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? '22222222-2222-4222-8222-222222222222';
    s.organizationId = overrides.organizationId ?? 'org-1';
    s.name = overrides.name ?? 'Lobby';
    s.slug = overrides.slug ?? 'lobby';
    s.orientation = overrides.orientation ?? ScreenOrientation.LANDSCAPE;
    s.resolutionW = overrides.resolutionW ?? 1920;
    s.resolutionH = overrides.resolutionH ?? 1080;
    s.status = overrides.status ?? ScreenStatus.PAIRING;
    s.enabled = overrides.enabled ?? true;
    s.tokenHash = overrides.tokenHash ?? null;
    s.tokenIssuedAt = overrides.tokenIssuedAt ?? null;
    s.lastSeenAt = overrides.lastSeenAt ?? null;
    s.lastIp = overrides.lastIp ?? null;
    s.userAgent = overrides.userAgent ?? null;
    s.currentGroupId = overrides.currentGroupId ?? null;
    s.currentPlaylistId = overrides.currentPlaylistId ?? null;
    s.metadata = overrides.metadata ?? {};
    s.createdAt = overrides.createdAt ?? new Date('2026-04-25T00:00:00.000Z');
    s.updatedAt = overrides.updatedAt ?? new Date('2026-04-25T00:00:00.000Z');
    return s;
  }

  function buildFindOneQb(screen: Screen): Record<string, unknown> {
    const qb: Record<string, unknown> = {};
    const chain = ['leftJoin', 'addSelect', 'where', 'andWhere'] as const;
    for (const m of chain) {
      qb[m] = jest.fn(() => qb);
    }
    qb.getRawAndEntities = jest.fn(async () => ({
      entities: [screen],
      raw: [{ s_currentPlaylistName: null }],
    }));
    return qb;
  }

  function makeService(
    screen: Screen,
    pairingMock: Record<string, jest.Mock>,
  ): { svc: ScreensService; saveMock: jest.Mock } {
    const saveMock = jest.fn(async (s: Screen) => s);
    const screenRepo = {
      createQueryBuilder: jest.fn(() => buildFindOneQb(screen)),
      save: saveMock,
    } as unknown as Repository<Screen>;

    const svc = new ScreensService(
      screenRepo,
      {} as never, // videoWallRepo
      {} as never, // organizations
      {} as never, // sites
      pairingMock as unknown as never, // pairing
      {} as never, // gateway
      {} as never, // playlistsLookup
      {} as never, // schedulesLookup
      {} as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      {} as never, // config
      {} as never, // alertRepo
    );
    return { svc, saveMock };
  }

  const META = { ip: null, userAgent: null };

  it('returns a plain 400 (not 429) while under the per-code budget', async () => {
    const unlocked = buildScreen();
    const pairing = {
      consumeDeviceCode: jest.fn(async () => null),
      recordFailedAttempt: jest.fn(async () => ({ attempts: 1, overCap: false })),
      invalidateCode: jest.fn(async () => undefined),
    };
    const { svc, saveMock } = makeService(unlocked, pairing);

    await expect(
      svc.bindDevice('org-1', 'user-1', unlocked.id, 'BAD234', META),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(pairing.recordFailedAttempt).toHaveBeenCalledWith('BAD234');
    expect(pairing.invalidateCode).not.toHaveBeenCalled();
    // No token ever minted on a failed bind.
    expect(saveMock).not.toHaveBeenCalled();
  });

  it('invalidates the code and throws 429 once the budget is exceeded', async () => {
    const unlocked = buildScreen();
    const pairing = {
      consumeDeviceCode: jest.fn(async () => null),
      recordFailedAttempt: jest.fn(async () => ({ attempts: 9, overCap: true })),
      invalidateCode: jest.fn(async () => undefined),
    };
    const { svc, saveMock } = makeService(unlocked, pairing);

    let thrown: unknown;
    try {
      await svc.bindDevice('org-1', 'user-1', unlocked.id, 'BAD234', META);
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    // Over-cap path BURNS the live code so it can't be guessed further.
    expect(pairing.invalidateCode).toHaveBeenCalledWith('BAD234');
    expect(saveMock).not.toHaveBeenCalled();
  });
});
