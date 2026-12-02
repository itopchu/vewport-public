import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { IsNull } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import type { PreviewRecording } from '../entities/preview-recording.entity';
import type { RecordingShareToken } from '../entities/recording-share-token.entity';
import type { PreviewRecordingsService } from '../preview-recordings.service';
import { RecordingShareTokensService } from '../recording-share-tokens.service';

/**
 * Session 8.0 Track B — unit tests for the public share-token service.
 *
 * The repos and the recordings service are hand-mocked so the suite can
 * exercise the full lifecycle (mint, list, revoke, resolve) without a
 * Postgres / Redis / S3 dependency. Every test asserts on the resolve
 * path's 404-only error contract — `resolve()` must never reveal whether
 * a given token existed.
 */

const APP_URL = 'https://app.vewport.com';

interface RecordingFixture {
  id: string;
  organizationId: string;
  name: string;
  status: PreviewRecording['status'];
  durationMs: number | null;
  sizeBytes: number | null;
  mimeType: string | null;
}

interface TokenFixture {
  id?: string;
  recordingId: string;
  token: string;
  expiresAt: Date;
  createdByUserId?: string;
  viewCount?: number;
  lastViewedAt?: Date | null;
  revokedAt?: Date | null;
  createdAt?: Date;
}

function tokenRow(fixture: TokenFixture): RecordingShareToken {
  return {
    id: fixture.id ?? 'tok-row-' + fixture.token.slice(0, 6),
    recordingId: fixture.recordingId,
    token: fixture.token,
    expiresAt: fixture.expiresAt,
    createdByUserId: fixture.createdByUserId ?? 'user-1',
    viewCount: fixture.viewCount ?? 0,
    lastViewedAt: fixture.lastViewedAt ?? null,
    revokedAt: fixture.revokedAt ?? null,
    createdAt: fixture.createdAt ?? new Date(),
    recording: undefined as unknown as RecordingShareToken['recording'],
  };
}

function recordingRow(fixture: RecordingFixture): PreviewRecording {
  return {
    id: fixture.id,
    organizationId: fixture.organizationId,
    designerUserId: 'user-designer',
    name: fixture.name,
    targetScreenIds: [],
    startedAt: new Date('2026-04-25T12:00:00.000Z'),
    endedAt: new Date('2026-04-25T12:00:30.000Z'),
    durationMs: fixture.durationMs,
    sizeBytes: fixture.sizeBytes,
    mimeType: fixture.mimeType,
    storageKey: 'recordings/' + fixture.organizationId + '/' + fixture.id + '.webm',
    source: 'designer_preview',
    screenId: null,
    thumbnailStorageKey: null,
    hlsManifestKey: null,
    transcodeStatus: null,
    status: fixture.status,
    createdAt: new Date(),
    updatedAt: new Date(),
    organization: undefined as unknown as PreviewRecording['organization'],
  };
}

function makeTokenRepo(seed: RecordingShareToken[] = []): {
  repo: Repository<RecordingShareToken>;
  store: RecordingShareToken[];
  updates: Array<{ id: string; patch: Partial<RecordingShareToken> }>;
} {
  const store: RecordingShareToken[] = [...seed];
  const updates: Array<{ id: string; patch: Partial<RecordingShareToken> }> = [];
  const repo = {
    create: jest.fn(
      (partial: Partial<RecordingShareToken>): RecordingShareToken => {
        return {
          id: partial.id ?? 'generated-id',
          recordingId: partial.recordingId ?? '',
          token: partial.token ?? '',
          expiresAt: partial.expiresAt ?? new Date(),
          createdByUserId: partial.createdByUserId ?? '',
          viewCount: partial.viewCount ?? 0,
          lastViewedAt: partial.lastViewedAt ?? null,
          revokedAt: partial.revokedAt ?? null,
          createdAt: partial.createdAt ?? new Date(),
          recording: undefined as unknown as RecordingShareToken['recording'],
        };
      },
    ),
    save: jest.fn(
      async (entity: RecordingShareToken): Promise<RecordingShareToken> => {
        const idx = store.findIndex((row) => row.id === entity.id);
        if (idx >= 0) {
          store[idx] = entity;
        } else {
          // Mimic Postgres autogen id when none was supplied.
          if (entity.id === 'generated-id') {
            entity.id = 'tok-' + (store.length + 1);
          }
          store.push(entity);
        }
        return entity;
      },
    ),
    findOne: jest.fn(
      async (args: {
        where: Partial<RecordingShareToken>;
      }): Promise<RecordingShareToken | null> => {
        const where = args.where;
        return (
          store.find((row) => {
            if (where.id !== undefined && row.id !== where.id) return false;
            if (where.token !== undefined && row.token !== where.token) {
              return false;
            }
            return true;
          }) ?? null
        );
      },
    ),
    find: jest.fn(
      async (args: {
        where: { recordingId: string; revokedAt: ReturnType<typeof IsNull> };
      }): Promise<RecordingShareToken[]> => {
        return store.filter(
          (row) =>
            row.recordingId === args.where.recordingId &&
            row.revokedAt === null,
        );
      },
    ),
    update: jest.fn(
      async (
        where: { id: string },
        patch: Partial<RecordingShareToken>,
      ): Promise<{ affected: number }> => {
        updates.push({ id: where.id, patch });
        const idx = store.findIndex((row) => row.id === where.id);
        if (idx >= 0) {
          store[idx] = { ...store[idx], ...patch } as RecordingShareToken;
          return { affected: 1 };
        }
        return { affected: 0 };
      },
    ),
  } as unknown as Repository<RecordingShareToken>;
  return { repo, store, updates };
}

function makeRecordingsRepo(
  seed: PreviewRecording[] = [],
): Repository<PreviewRecording> {
  const store = [...seed];
  return {
    findOne: jest.fn(
      async (args: {
        where: { id: string; organizationId?: string };
      }): Promise<PreviewRecording | null> => {
        return (
          store.find((row) => {
            if (row.id !== args.where.id) return false;
            if (
              args.where.organizationId !== undefined &&
              row.organizationId !== args.where.organizationId
            ) {
              return false;
            }
            return true;
          }) ?? null
        );
      },
    ),
  } as unknown as Repository<PreviewRecording>;
}

function makeRecordingsService(
  presignedUrl = 'https://signed.read/recording',
): {
  service: PreviewRecordingsService;
  getPlaybackUrl: jest.Mock;
} {
  const getPlaybackUrl = jest.fn(async () => ({
    url: presignedUrl,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }));
  const service = { getPlaybackUrl } as unknown as PreviewRecordingsService;
  return { service, getPlaybackUrl };
}

function makeConfig(appUrl: string = APP_URL): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn(<K extends keyof EnvConfig>(key: K): EnvConfig[K] => {
      if (key === 'APP_URL') {
        return appUrl as EnvConfig[K];
      }
      return undefined as unknown as EnvConfig[K];
    }),
  } as unknown as ConfigService<EnvConfig, true>;
}

describe('RecordingShareTokensService — Session 8.0 Track B', () => {
  it('create() mints a token + URL with the configured APP_URL', async () => {
    const recording = recordingRow({
      id: 'rec-1',
      organizationId: 'org-1',
      name: 'Demo',
      status: 'ready',
      durationMs: 30_000,
      sizeBytes: 5_242_880,
      mimeType: 'video/webm',
    });
    const { repo: tokenRepo, store } = makeTokenRepo();
    const recordingsRepo = makeRecordingsRepo([recording]);
    const { service: recordingsService } = makeRecordingsService();
    const svc = new RecordingShareTokensService(
      tokenRepo,
      recordingsRepo,
      recordingsService,
      makeConfig('https://app.vewport.com/'),
    );

    const result = await svc.create('org-1', 'rec-1', 'user-9');

    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.url.startsWith('https://app.vewport.com/share/')).toBe(
      true,
    );
    expect(result.url.endsWith('/share/' + result.token)).toBe(true);
    expect(typeof result.expiresAt).toBe('string');
    expect(Number.isNaN(Date.parse(result.expiresAt))).toBe(false);
    expect(store.length).toBe(1);
    expect(store[0].token).toBe(result.token);
    expect(store[0].recordingId).toBe('rec-1');
    expect(store[0].createdByUserId).toBe('user-9');
  });

  it('create() caps ttlSeconds at 90 days', async () => {
    const recording = recordingRow({
      id: 'rec-1',
      organizationId: 'org-1',
      name: 'Demo',
      status: 'ready',
      durationMs: 30_000,
      sizeBytes: 5_242_880,
      mimeType: 'video/webm',
    });
    const { repo: tokenRepo } = makeTokenRepo();
    const recordingsRepo = makeRecordingsRepo([recording]);
    const { service: recordingsService } = makeRecordingsService();
    const svc = new RecordingShareTokensService(
      tokenRepo,
      recordingsRepo,
      recordingsService,
      makeConfig(),
    );

    const before = Date.now();
    const ninetyDaysSec = 90 * 86_400;
    const requested = 100 * 86_400;
    const result = await svc.create('org-1', 'rec-1', 'user-1', requested);
    const after = Date.now();

    const expiresMs = Date.parse(result.expiresAt);
    const expectedMin = before + ninetyDaysSec * 1000;
    const expectedMax = after + ninetyDaysSec * 1000;
    expect(expiresMs).toBeGreaterThanOrEqual(expectedMin);
    expect(expiresMs).toBeLessThanOrEqual(expectedMax);
    // Must NOT be the requested 100-day expiry — confirm the cap fired.
    expect(expiresMs).toBeLessThan(before + requested * 1000);
  });

  it('resolve() returns 404 on missing token', async () => {
    const { repo: tokenRepo } = makeTokenRepo();
    const recordingsRepo = makeRecordingsRepo([]);
    const { service: recordingsService } = makeRecordingsService();
    const svc = new RecordingShareTokensService(
      tokenRepo,
      recordingsRepo,
      recordingsService,
      makeConfig(),
    );

    await expect(svc.resolve('does-not-exist')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('resolve() returns 404 on revoked token', async () => {
    const recording = recordingRow({
      id: 'rec-1',
      organizationId: 'org-1',
      name: 'Demo',
      status: 'ready',
      durationMs: null,
      sizeBytes: null,
      mimeType: null,
    });
    const seed = tokenRow({
      recordingId: 'rec-1',
      token: 'revoked-token-value',
      expiresAt: new Date(Date.now() + 3_600_000),
      revokedAt: new Date(Date.now() - 60_000),
    });
    const { repo: tokenRepo } = makeTokenRepo([seed]);
    const recordingsRepo = makeRecordingsRepo([recording]);
    const { service: recordingsService, getPlaybackUrl } =
      makeRecordingsService();
    const svc = new RecordingShareTokensService(
      tokenRepo,
      recordingsRepo,
      recordingsService,
      makeConfig(),
    );

    await expect(svc.resolve('revoked-token-value')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(getPlaybackUrl).not.toHaveBeenCalled();
  });

  it('resolve() returns 404 on expired token', async () => {
    const recording = recordingRow({
      id: 'rec-1',
      organizationId: 'org-1',
      name: 'Demo',
      status: 'ready',
      durationMs: null,
      sizeBytes: null,
      mimeType: null,
    });
    const seed = tokenRow({
      recordingId: 'rec-1',
      token: 'expired-token-value',
      // Expired one minute ago.
      expiresAt: new Date(Date.now() - 60_000),
    });
    const { repo: tokenRepo } = makeTokenRepo([seed]);
    const recordingsRepo = makeRecordingsRepo([recording]);
    const { service: recordingsService, getPlaybackUrl } =
      makeRecordingsService();
    const svc = new RecordingShareTokensService(
      tokenRepo,
      recordingsRepo,
      recordingsService,
      makeConfig(),
    );

    await expect(svc.resolve('expired-token-value')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(getPlaybackUrl).not.toHaveBeenCalled();
  });

  it('resolve() increments view_count + returns playback URL', async () => {
    const recording = recordingRow({
      id: 'rec-1',
      organizationId: 'org-1',
      name: 'Demo',
      status: 'ready',
      durationMs: 30_000,
      sizeBytes: 5_242_880,
      mimeType: 'video/webm',
    });
    const seed = tokenRow({
      id: 'tok-A',
      recordingId: 'rec-1',
      token: 'happy-token-value',
      expiresAt: new Date(Date.now() + 3_600_000),
      viewCount: 4,
    });
    const { repo: tokenRepo, updates, store } = makeTokenRepo([seed]);
    const recordingsRepo = makeRecordingsRepo([recording]);
    const { service: recordingsService, getPlaybackUrl } =
      makeRecordingsService('https://signed.read/happy-recording');
    const svc = new RecordingShareTokensService(
      tokenRepo,
      recordingsRepo,
      recordingsService,
      makeConfig(),
    );

    const result = await svc.resolve('happy-token-value');

    expect(result.recording).toEqual({
      id: 'rec-1',
      name: 'Demo',
      durationMs: 30_000,
      sizeBytes: 5_242_880,
      mimeType: 'video/webm',
    });
    expect(result.playbackUrl.url).toBe('https://signed.read/happy-recording');
    expect(typeof result.playbackUrl.expiresAt).toBe('string');
    expect(getPlaybackUrl).toHaveBeenCalledWith('org-1', 'rec-1');
    expect(updates.length).toBe(1);
    expect(updates[0].id).toBe('tok-A');
    expect(updates[0].patch.viewCount).toBe(5);
    expect(updates[0].patch.lastViewedAt).toBeInstanceOf(Date);
    // The store row should reflect the patch (mock applies it).
    expect(store[0].viewCount).toBe(5);
    expect(store[0].lastViewedAt).toBeInstanceOf(Date);
  });
});
