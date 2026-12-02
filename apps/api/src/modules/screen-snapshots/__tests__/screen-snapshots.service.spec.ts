import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Repository } from 'typeorm';
import {
  ScreenSnapshotsService,
  SNAPSHOT_READ_TTL_SECONDS,
} from '../screen-snapshots.service';
import { SnapshotState } from '../dto/snapshot-state.enum';
import type { MediaUrlSigner } from '../../media/services/media-url-signer.service';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import type { Screen } from '../../screens/entities/screen.entity';

function makeScreen(overrides: Partial<Screen> = {}): Screen {
  return {
    id: 'scr-1',
    organizationId: 'org-1',
    snapshotKey: null,
    snapshotUpdatedAt: null,
    snapshotContentHash: null,
    snapshotState: null,
    ...overrides,
  } as Screen;
}

interface RepoStub {
  update: jest.Mock;
}

function buildHarness(opts: {
  headObject?: jest.Mock;
  getPresignedUploadUrl?: jest.Mock;
  signKey?: jest.Mock;
  initialLastCommitAt?: Map<string, number>;
} = {}) {
  const repo: RepoStub = {
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const storage: Partial<MediaStorage> = {
    getPresignedUploadUrl:
      opts.getPresignedUploadUrl ?? jest.fn().mockResolvedValue('https://signed.example/upload'),
    headObject:
      opts.headObject ?? jest.fn().mockResolvedValue({ contentLength: 12_345, etag: 'e' }),
  };
  const signer: Partial<MediaUrlSigner> = {
    signKey: opts.signKey ?? jest.fn().mockResolvedValue('https://signed.example/read'),
  };
  const service = new ScreenSnapshotsService(
    repo as unknown as Repository<Screen>,
    signer as MediaUrlSigner,
    storage as MediaStorage,
  );
  return { service, repo, storage, signer };
}

describe('ScreenSnapshotsService.issueUploadUrl', () => {
  it.each([undefined, 0, -1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('refuses invalid exact size %s before signing', async (value) => {
    const { service, storage } = buildHarness();
    await expect(service.issueUploadUrl(makeScreen(), value as number)).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.getPresignedUploadUrl).not.toHaveBeenCalled();
  });

  it('refuses an oversized JPEG before signing and permits the exact maximum', async () => {
    const { service, storage } = buildHarness();
    await expect(service.issueUploadUrl(makeScreen(), 60_001)).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(storage.getPresignedUploadUrl).not.toHaveBeenCalled();
    await service.issueUploadUrl(makeScreen(), 60_000);
    expect(storage.getPresignedUploadUrl).toHaveBeenCalledWith(expect.any(String), 'image/jpeg', 60_000, expect.any(Number));
  });

  it('builds the per-screen key from org + screen id and returns the bundle', async () => {
    const { service, storage } = buildHarness();
    const screen = makeScreen({ id: 'scr-7', organizationId: 'org-9' });
    const bundle = await service.issueUploadUrl(screen, 12_345);
    expect(bundle.key).toBe('org/org-9/screens/scr-7/snapshot.jpg');
    expect(bundle.contentType).toBe('image/jpeg');
    expect(bundle.maxBytes).toBe(60_000);
    // Sign the already-encoded exact length, not the larger transport maximum.
    expect(storage.getPresignedUploadUrl).toHaveBeenCalledWith(
      'org/org-9/screens/scr-7/snapshot.jpg',
      'image/jpeg',
      12_345,
      expect.any(Number),
    );
    expect(bundle.uploadUrl).toBe('https://signed.example/upload');
    expect(new Date(bundle.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });
});

describe('ScreenSnapshotsService.commit', () => {
  const validHash = 'a'.repeat(64);
  const otherHash = 'b'.repeat(64);

  it('persists a fresh available commit and returns updatedAt', async () => {
    const { service, repo } = buildHarness();
    const screen = makeScreen();
    const res = await service.commit(screen, {
      contentHash: validHash,
      byteSize: 12_345,
      state: SnapshotState.AVAILABLE,
    });
    expect(res.skipped).toBe(false);
    expect(res.updatedAt).toMatch(/T/);
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'scr-1', organizationId: 'org-1' },
      expect.objectContaining({
        snapshotKey: 'org/org-1/screens/scr-1/snapshot.jpg',
        snapshotContentHash: validHash,
        snapshotState: SnapshotState.AVAILABLE,
      }),
    );
  });

  it('short-circuits with skipped=true when the contentHash matches the stored hash', async () => {
    const { service, repo } = buildHarness();
    const screen = makeScreen({
      snapshotContentHash: validHash,
      snapshotKey: 'org/org-1/screens/scr-1/snapshot.jpg',
      snapshotState: SnapshotState.AVAILABLE,
      snapshotUpdatedAt: new Date(Date.now() - 1_000),
    });
    const res = await service.commit(screen, {
      contentHash: validHash,
      byteSize: 12_345,
      state: SnapshotState.AVAILABLE,
    });
    expect(res.skipped).toBe(true);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('rejects when the byteSize exceeds the cap', async () => {
    const { service } = buildHarness();
    await expect(
      service.commit(makeScreen(), {
        contentHash: validHash,
        byteSize: 60_001,
        state: SnapshotState.AVAILABLE,
      }),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
  });

  it('rejects available commit when the object is not present at the key', async () => {
    const { service } = buildHarness({ headObject: jest.fn().mockResolvedValue(null) });
    await expect(
      service.commit(makeScreen(), {
        contentHash: validHash,
        byteSize: 1000,
        state: SnapshotState.AVAILABLE,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects when the stored byte size diverges from the reported byteSize by more than 5%', async () => {
    const { service } = buildHarness({
      headObject: jest.fn().mockResolvedValue({ contentLength: 50_000, etag: 'e' }),
    });
    await expect(
      service.commit(makeScreen(), {
        contentHash: validHash,
        byteSize: 12_345,
        state: SnapshotState.AVAILABLE,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throttles a second commit within the per-screen minimum interval', async () => {
    const { service, repo } = buildHarness();
    const screen = makeScreen();
    await service.commit(screen, {
      contentHash: validHash,
      byteSize: 12_345,
      state: SnapshotState.AVAILABLE,
    });
    // Same screen, immediate retry, different hash so dedup isn't the gate.
    await expect(
      service.commit(makeScreen({ snapshotContentHash: validHash }), {
        contentHash: otherHash,
        byteSize: 12_345,
        state: SnapshotState.AVAILABLE,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    // Only the first commit landed in the repo.
    expect(repo.update).toHaveBeenCalledTimes(1);
  });

  it('accepts an unavailable_iframe commit without touching headObject and clears the key', async () => {
    const head = jest.fn();
    const { service, repo } = buildHarness({ headObject: head });
    await service.commit(makeScreen(), {
      contentHash: validHash,
      byteSize: 0,
      state: SnapshotState.UNAVAILABLE_IFRAME,
    });
    expect(head).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'scr-1', organizationId: 'org-1' },
      expect.objectContaining({
        snapshotKey: null,
        snapshotContentHash: null,
        snapshotState: SnapshotState.UNAVAILABLE_IFRAME,
      }),
    );
  });
});

describe('ScreenSnapshotsService.hydrate', () => {
  it('returns state=none when the screen has never committed', async () => {
    const { service } = buildHarness();
    const out = await service.hydrate(makeScreen());
    expect(out).toEqual({ signedUrl: null, updatedAt: null, state: 'none' });
  });

  it('returns the iframe sentinel with no signed URL', async () => {
    const { service } = buildHarness();
    const screen = makeScreen({
      snapshotState: SnapshotState.UNAVAILABLE_IFRAME,
      snapshotUpdatedAt: new Date('2026-05-28T08:00:00Z'),
    });
    const out = await service.hydrate(screen);
    expect(out).toEqual({
      signedUrl: null,
      updatedAt: '2026-05-28T08:00:00.000Z',
      state: 'unavailable_iframe',
    });
  });

  it('returns state=available with a signed URL when the snapshot is fresh', async () => {
    const { service, signer } = buildHarness();
    const screen = makeScreen({
      snapshotKey: 'org/org-1/screens/scr-1/snapshot.jpg',
      snapshotState: SnapshotState.AVAILABLE,
      snapshotUpdatedAt: new Date(Date.now() - 1_000),
    });
    const out = await service.hydrate(screen);
    expect(out.state).toBe('available');
    expect(out.signedUrl).toBe('https://signed.example/read');
    expect(signer.signKey).toHaveBeenCalledWith(
      'org/org-1/screens/scr-1/snapshot.jpg',
      SNAPSHOT_READ_TTL_SECONDS,
    );
  });

  it('flips state to stale once the snapshot is older than the threshold', async () => {
    const { service } = buildHarness();
    const screen = makeScreen({
      snapshotKey: 'org/org-1/screens/scr-1/snapshot.jpg',
      snapshotState: SnapshotState.AVAILABLE,
      snapshotUpdatedAt: new Date(Date.now() - 10 * 60 * 1000), // 10 min ago
    });
    const out = await service.hydrate(screen);
    expect(out.state).toBe('stale');
    expect(out.signedUrl).toBe('https://signed.example/read');
  });
});
