import { beforeEach, describe, expect, it } from 'vitest';
import { MediaAssetStatus, MediaType, type MediaAsset, type StorageUsage } from '@vewport/shared-types';
import { useMediaStore } from '../mediaStore';

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: overrides.id ?? 'media-1',
    organizationId: overrides.organizationId ?? 'org-1',
    fileName: overrides.fileName ?? 'hero.jpg',
    originalName: overrides.originalName ?? 'hero.jpg',
    mediaType: overrides.mediaType ?? MediaType.IMAGE,
    mimeType: overrides.mimeType ?? 'image/jpeg',
    fileSize: overrides.fileSize ?? 1024,
    width: overrides.width ?? 1920,
    height: overrides.height ?? 1080,
    duration: overrides.duration ?? null,
    url: overrides.url ?? 'http://example.com/hero.jpg',
    thumbnailUrl: overrides.thumbnailUrl ?? 'http://example.com/hero_thumb.jpg',
    storageKey: overrides.storageKey ?? 'org/org-1/media/hero.jpg',
    checksumSha256: overrides.checksumSha256 ?? 'abc123',
    externalUrl: overrides.externalUrl ?? null,
    embedProvider: overrides.embedProvider ?? null,
    streamProtocol: overrides.streamProtocol ?? null,
    tags: overrides.tags ?? [],
    status: overrides.status ?? MediaAssetStatus.READY,
    uploadedByUserId: overrides.uploadedByUserId ?? 'user-1',
    createdAt: overrides.createdAt ?? '2026-04-22T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-04-22T00:00:00.000Z',
    // Track A (Session 6.3) — HLS ladder metadata. Non-video fixtures carry
    // the `skipped`/empty defaults so store-level serialization matches
    // production payloads.
    renditions: overrides.renditions ?? [],
    hlsManifestKey: overrides.hlsManifestKey ?? null,
    transcodeStatus: overrides.transcodeStatus ?? 'skipped',
    embedRefreshSeconds: overrides.embedRefreshSeconds ?? null,
    importSource: overrides.importSource ?? null,
    importRef: overrides.importRef ?? null,
    derivedPlaylistId: overrides.derivedPlaylistId ?? null,
  };
}

function reset(): void {
  useMediaStore.getState().reset();
}

describe('mediaStore', () => {
  beforeEach(() => reset());

  it('has sane defaults', () => {
    const s = useMediaStore.getState();
    expect(s.assetsById).toEqual({});
    expect(s.cursor).toBeNull();
    expect(s.hasMore).toBe(false);
    expect(s.usage).toBeNull();
  });

  it('setAssets replaces map and tracks cursor/hasMore', () => {
    const assets = [makeAsset({ id: 'a' }), makeAsset({ id: 'b' })];
    useMediaStore.getState().setAssets(assets, 'cursor-xyz');
    const s = useMediaStore.getState();
    expect(Object.keys(s.assetsById).sort()).toEqual(['a', 'b']);
    expect(s.cursor).toBe('cursor-xyz');
    expect(s.hasMore).toBe(true);

    useMediaStore.getState().setAssets([makeAsset({ id: 'c' })], null);
    const s2 = useMediaStore.getState();
    expect(Object.keys(s2.assetsById)).toEqual(['c']);
    expect(s2.hasMore).toBe(false);
  });

  it('appendAssets merges without dropping existing entries', () => {
    useMediaStore.getState().setAssets([makeAsset({ id: 'a' })], 'c1');
    useMediaStore.getState().appendAssets([makeAsset({ id: 'b' }), makeAsset({ id: 'c' })], null);
    const s = useMediaStore.getState();
    expect(Object.keys(s.assetsById).sort()).toEqual(['a', 'b', 'c']);
    expect(s.cursor).toBeNull();
    expect(s.hasMore).toBe(false);
  });

  it('upsertAsset dedupes by id and replaces the existing entry', () => {
    useMediaStore.getState().upsertAsset(makeAsset({ id: 'a', fileName: 'old.jpg' }));
    useMediaStore.getState().upsertAsset(makeAsset({ id: 'a', fileName: 'new.jpg' }));
    const s = useMediaStore.getState();
    expect(Object.keys(s.assetsById)).toEqual(['a']);
    expect(s.assetsById.a?.fileName).toBe('new.jpg');
  });

  it('removeAsset drops the id and is a no-op for unknown ids', () => {
    useMediaStore.getState().setAssets([makeAsset({ id: 'a' }), makeAsset({ id: 'b' })], null);
    const prev = useMediaStore.getState();
    useMediaStore.getState().removeAsset('ghost');
    expect(useMediaStore.getState()).toBe(prev);
    useMediaStore.getState().removeAsset('a');
    expect(Object.keys(useMediaStore.getState().assetsById)).toEqual(['b']);
  });

  it('setUsage stores the usage payload', () => {
    const usage: StorageUsage = { usedBytes: 1024, limitBytes: 10240, percentUsed: 10 };
    useMediaStore.getState().setUsage(usage);
    expect(useMediaStore.getState().usage).toEqual(usage);
  });

  it('reset returns store to initial state', () => {
    useMediaStore.getState().setAssets([makeAsset()], 'c');
    useMediaStore.getState().setUsage({ usedBytes: 1, limitBytes: 2, percentUsed: 50 });
    useMediaStore.getState().reset();
    const s = useMediaStore.getState();
    expect(s.assetsById).toEqual({});
    expect(s.cursor).toBeNull();
    expect(s.hasMore).toBe(false);
    expect(s.usage).toBeNull();
  });
});
