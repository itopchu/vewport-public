import 'reflect-metadata';
import {
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { ScreenStatus } from '@vewport/shared-types';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { VideoWallTile } from '../../video-walls/entities/video-wall-tile.entity';
import type { PairingConsumeResult } from '../../pairing/pairing.service';
import { TilePlayerService } from '../tile-player.service';

/**
 * Unit tests for {@link TilePlayerService} — wall-native tile pairing (video-wall
 * full fork Phase 3). In-memory fakes only. Focus:
 *  - the mint runs the quota gate FIRST, inside the transaction, BEFORE any token
 *    field is stamped, so an over-cap pair leaves the tile untouched (tokenHash
 *    stays null) and the structured Forbidden(PlanLimitError) surfaces verbatim;
 *  - a successful mint stamps tokenHash + createdByUserId TOGETHER (CK-safe),
 *    leaves status 'pairing', and returns the {screen, token, config} bundle;
 *  - heartbeat persists via a targeted, tenant-scoped update() of EXACTLY the
 *    heartbeat-owned columns (lastSeenAt, status, lastIp, userAgent) — NEVER a
 *    full-entity save(tile), which rewrites every column from the guard's
 *    connect-time snapshot and clobbers anything written concurrently (the
 *    snapshot-clobber bug class, ADR 168);
 *  - getConfig 404s on a missing org.
 */

/** The four columns the tile heartbeat owns — nothing more, nothing less. */
const OWNED_COLUMNS = ['lastIp', 'lastSeenAt', 'status', 'userAgent'] as const;

interface FakeTileRepo {
  findOne: jest.Mock;
  save: jest.Mock;
  update: jest.Mock;
  manager: { transaction: jest.Mock };
}

function makeTileRepo(): { repo: FakeTileRepo; managerSave: jest.Mock } {
  const managerSave: jest.Mock = jest.fn(async (e: VideoWallTile) => e);
  const managerRepo = { save: managerSave };
  const repo: FakeTileRepo = {
    findOne: jest.fn(),
    // Poison pill: only the pairing mint (via the transaction manager) may
    // save; a repo-level save() is the full-entity clobber the heartbeat must
    // never perform.
    save: jest.fn(async () => {
      throw new Error('heartbeat must never full-entity save() the tile');
    }),
    update: jest.fn(async () => ({ affected: 1 })),
    manager: {
      transaction: jest.fn(async (cb: (m: unknown) => Promise<unknown>) =>
        cb({ getRepository: () => managerRepo }),
      ),
    },
  };
  return { repo, managerSave };
}

function makeTile(overrides: Partial<VideoWallTile> = {}): VideoWallTile {
  return {
    id: 'tile-1',
    videoWallId: 'wall-1',
    organizationId: 'org-1',
    name: 'Lobby tile',
    slug: 'lobby-tile-abcd',
    status: 'pairing',
    tokenHash: null,
    tokenIssuedAt: null,
    createdByUserId: null,
    lastSeenAt: null,
    lastIp: null,
    userAgent: null,
    viewport: { x: 0, y: 0, w: 1920, h: 1080 },
    ...overrides,
  } as VideoWallTile;
}

const ORG = { id: 'org-1', plan: 'free' } as unknown as Organization;

function makeConfigBuilder(): Record<string, jest.Mock> {
  return {
    toTileScreenResponse: jest.fn(() => ({ id: 'tile-1', deviceKind: 'tile' })),
    buildTileConfig: jest.fn(async () => ({ wsNamespace: '/screens' })),
  };
}

function makeOrgRepo(org: Organization | null): Record<string, jest.Mock> {
  return { findOne: jest.fn(async () => org) };
}

const META = { ip: '203.0.113.7', userAgent: 'kiosk/1' };

describe('TilePlayerService.mintAndBuild', () => {
  it('asserts quota BEFORE stamping; an over-cap pair leaves the tile untouched', async () => {
    const { repo, managerSave } = makeTileRepo();
    const tile = makeTile();
    const screenQuota = {
      assertCanPairWithinQuota: jest.fn(async () => {
        throw new ForbiddenException({ code: 'PLAN_LIMIT_EXCEEDED' });
      }),
    };
    const svc = new TilePlayerService(
      repo as never,
      makeOrgRepo(ORG) as never,
      screenQuota as never,
      makeConfigBuilder() as never,
    );

    await expect(svc.mintAndBuild(tile, 'user-9', META)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    // Token never stamped → tile holds no quota slot, CK never approached.
    expect(tile.tokenHash).toBeNull();
    expect(tile.createdByUserId).toBeNull();
    expect(managerSave).not.toHaveBeenCalled();
    expect(screenQuota.assertCanPairWithinQuota).toHaveBeenCalledTimes(1);
  });

  it('stamps tokenHash + owner together (CK-safe), keeps status pairing, returns the bundle', async () => {
    const { repo, managerSave } = makeTileRepo();
    const tile = makeTile();
    const screenQuota = { assertCanPairWithinQuota: jest.fn(async () => undefined) };
    const configBuilder = makeConfigBuilder();
    const svc = new TilePlayerService(
      repo as never,
      makeOrgRepo(ORG) as never,
      screenQuota as never,
      configBuilder as never,
    );

    const bundle = await svc.mintAndBuild(tile, 'user-9', META);

    // Owner + token stamped in the SAME save → CK_no_token_without_owner holds.
    expect(tile.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tile.createdByUserId).toBe('user-9');
    expect(tile.tokenIssuedAt).toBeInstanceOf(Date);
    expect(tile.lastIp).toBe('203.0.113.7');
    // Status stays 'pairing' until the first heartbeat flips it online.
    expect(tile.status).toBe('pairing');
    expect(managerSave).toHaveBeenCalledTimes(1);
    // The raw token (not the hash) is returned to the device.
    expect(bundle.token).not.toBe(tile.tokenHash);
    expect(typeof bundle.token).toBe('string');
    expect(configBuilder.buildTileConfig).toHaveBeenCalledWith(tile, ORG);
    expect(bundle.screen).toEqual({ id: 'tile-1', deviceKind: 'tile' });
  });

  it('404s when the tile org is missing (data integrity)', async () => {
    const { repo } = makeTileRepo();
    const tile = makeTile();
    const screenQuota = { assertCanPairWithinQuota: jest.fn(async () => undefined) };
    const svc = new TilePlayerService(
      repo as never,
      makeOrgRepo(null) as never,
      screenQuota as never,
      makeConfigBuilder() as never,
    );

    await expect(svc.mintAndBuild(tile, 'user-9', META)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('TilePlayerService.findTileForPairing', () => {
  it('resolves the tile tenant-scoped by the code org', async () => {
    const { repo } = makeTileRepo();
    const tile = makeTile();
    repo.findOne.mockResolvedValueOnce(tile);
    const svc = new TilePlayerService(
      repo as never,
      makeOrgRepo(ORG) as never,
      { assertCanPairWithinQuota: jest.fn() } as never,
      makeConfigBuilder() as never,
    );

    const consumed: PairingConsumeResult = {
      screenId: 'tile-1',
      organizationId: 'org-1',
      issuedByUserId: 'user-9',
      kind: 'tile',
    };
    const found = await svc.findTileForPairing(consumed);

    expect(found).toBe(tile);
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { id: 'tile-1', organizationId: 'org-1' },
    });
  });
});

describe('TilePlayerService.recordHeartbeat', () => {
  it('persists via update() with EXACTLY the owned columns and never calls save()', async () => {
    const { repo } = makeTileRepo();
    const tile = makeTile({ status: 'pairing' });
    const svc = new TilePlayerService(
      repo as never,
      makeOrgRepo(ORG) as never,
      { assertCanPairWithinQuota: jest.fn() } as never,
      makeConfigBuilder() as never,
    );

    const at = await svc.recordHeartbeat(tile, ScreenStatus.ONLINE, META);

    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledTimes(1);
    const [where, patch] = repo.update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    // Tenant-scoped, token-bound row — a stale or cross-org entity can never
    // write another tile's row.
    expect(where).toEqual({ id: 'tile-1', organizationId: 'org-1' });
    // Exactly the owned columns — a fifth column here means a clobber risk.
    expect(Object.keys(patch).sort()).toEqual([...OWNED_COLUMNS]);
    expect(patch).toEqual({
      lastSeenAt: at,
      status: 'online',
      lastIp: '203.0.113.7',
      userAgent: 'kiosk/1',
    });
  });

  it('maps an explicit OFFLINE report to offline', async () => {
    const { repo } = makeTileRepo();
    const tile = makeTile({ status: 'online' });
    const svc = new TilePlayerService(
      repo as never,
      makeOrgRepo(ORG) as never,
      { assertCanPairWithinQuota: jest.fn() } as never,
      makeConfigBuilder() as never,
    );

    await svc.recordHeartbeat(tile, ScreenStatus.OFFLINE, META);

    expect(repo.save).not.toHaveBeenCalled();
    const [, patch] = repo.update.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(patch.status).toBe('offline');
  });

  it('surfaces a persistence failure as a typed 500 (never swallowed)', async () => {
    const { repo } = makeTileRepo();
    repo.update.mockRejectedValueOnce(new Error('connection reset'));
    const svc = new TilePlayerService(
      repo as never,
      makeOrgRepo(ORG) as never,
      { assertCanPairWithinQuota: jest.fn() } as never,
      makeConfigBuilder() as never,
    );

    await expect(
      svc.recordHeartbeat(makeTile(), ScreenStatus.ONLINE, META),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});
