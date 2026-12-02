import { InternalServerErrorException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { ScreenStatus } from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * markOfflineStale is a single `UPDATE … RETURNING` (idle-load reduction,
 * 2026-07-21): the old find-then-update pair cost two round-trips per 30s
 * sweep and had a TOCTOU window in which a heartbeat landing between the
 * SELECT and the UPDATE was flipped offline anyway. These tests pin the
 * one-statement shape, the snake_case RETURNING → camelCase projection
 * mapping, and the write-time predicate that closes the race.
 */
describe('ScreensService.markOfflineStale — single UPDATE…RETURNING sweep', () => {
  const OLDER_THAN = new Date('2026-07-21T12:00:00.000Z');

  interface Harness {
    svc: ScreensService;
    qb: {
      update: jest.Mock;
      set: jest.Mock;
      where: jest.Mock;
      andWhere: jest.Mock;
      returning: jest.Mock;
      execute: jest.Mock;
    };
    find: jest.Mock;
    createQueryBuilder: jest.Mock;
  }

  function makeSvc(
    executeImpl: () => Promise<{ raw: unknown[] }>,
  ): Harness {
    const qb = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: jest.fn(executeImpl),
    };
    const find = jest.fn();
    const createQueryBuilder = jest.fn(() => qb);
    const screenRepo = { createQueryBuilder, find };
    const svc = new ScreensService(
      screenRepo as unknown as Repository<Screen>,
      {} as never, // videoWallRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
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
      { get: jest.fn(() => false) } as never, // config
      {} as never, // alertRepo
    );
    return { svc, qb, find, createQueryBuilder };
  }

  it('issues ONE statement — no SELECT before the UPDATE', async () => {
    const { svc, qb, find, createQueryBuilder } = makeSvc(async () => ({
      raw: [],
    }));
    await svc.markOfflineStale(OLDER_THAN);
    expect(find).not.toHaveBeenCalled();
    expect(createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(qb.execute).toHaveBeenCalledTimes(1);
  });

  it('re-checks the stale predicate AT WRITE TIME (closes the SELECT→UPDATE race)', async () => {
    const { svc, qb } = makeSvc(async () => ({ raw: [] }));
    await svc.markOfflineStale(OLDER_THAN);
    expect(qb.set).toHaveBeenCalledWith({ status: ScreenStatus.OFFLINE });
    expect(qb.where).toHaveBeenCalledWith('status = :status', {
      status: ScreenStatus.ONLINE,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('last_seen_at < :olderThan', {
      olderThan: OLDER_THAN,
    });
  });

  it('projects the RETURNING columns in DB (snake_case) form', async () => {
    const { svc, qb } = makeSvc(async () => ({ raw: [] }));
    await svc.markOfflineStale(OLDER_THAN);
    expect(qb.returning).toHaveBeenCalledWith([
      'id',
      'organization_id',
      'name',
      'last_seen_at',
    ]);
  });

  it('maps raw snake_case rows to the camelCase projection the sweep consumes', async () => {
    const lastSeen = new Date('2026-07-21T11:58:00.000Z');
    const { svc } = makeSvc(async () => ({
      raw: [
        {
          id: 'screen-1',
          organization_id: 'org-1',
          name: 'Lobby',
          last_seen_at: lastSeen,
        },
      ],
    }));
    const flipped = await svc.markOfflineStale(OLDER_THAN);
    expect(flipped).toEqual([
      {
        id: 'screen-1',
        organizationId: 'org-1',
        name: 'Lobby',
        lastSeenAt: lastSeen,
      },
    ]);
  });

  it('returns [] when nothing was stale', async () => {
    const { svc } = makeSvc(async () => ({ raw: [] }));
    await expect(svc.markOfflineStale(OLDER_THAN)).resolves.toEqual([]);
  });

  it('wraps a driver failure in a typed exception', async () => {
    const { svc } = makeSvc(async () => {
      throw new Error('connection reset');
    });
    await expect(svc.markOfflineStale(OLDER_THAN)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });
});
