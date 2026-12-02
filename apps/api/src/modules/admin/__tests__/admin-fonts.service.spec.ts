import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  MediaAssetStatus,
  MediaType,
  PlatformAuditAction,
} from '@vewport/shared-types';
import { AdminFontsService, type AdminFontsActor } from '../admin-fonts.service';
import { PLATFORM_ORG_ID } from '../../../common/platform-org';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { MediaContent } from '../../media/entities/media-content.entity';

const ACTOR: AdminFontsActor = {
  userId: 'admin-1',
  email: 'fixture-account-13@example.invalid',
  ip: '203.0.113.7',
};

const FONT_BYTES = Buffer.from('wOFF2-pretend-font-bytes');

function fontRow(p: Partial<MediaAsset>): MediaAsset {
  return {
    id: 'font-1',
    organizationId: 'org-1',
    fileName: 'Brand-Regular.woff2',
    mediaType: MediaType.FONT,
    status: MediaAssetStatus.READY,
    mimeType: 'font/woff2',
    fileSize: FONT_BYTES.length,
    storageKey: 'org/org-1/media/font-1.woff2',
    checksumSha256: 'a'.repeat(64),
    originalName: 'Brand-Regular.woff2',
    fontFamily: 'Brand Sans',
    uploadedByUserId: 'user-7',
    isGlobal: false,
    globalFontSource: null,
    createdAt: new Date('2026-07-25T00:00:00.000Z'),
    ...p,
  } as MediaAsset;
}

interface Mocks {
  service: AdminFontsService;
  mediaRepo: {
    findOne: jest.Mock;
    find: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
    create: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  contentRepo: { findOne: jest.Mock; save: jest.Mock; create: jest.Mock };
  orgRepo: { findOne: jest.Mock; find: jest.Mock };
  fonts: { toOrgFont: jest.Mock };
  audit: { record: jest.Mock };
  storage: { getObject: jest.Mock; putObject: jest.Mock; deleteObject: jest.Mock };
  /** Resolve what `findCopyOf`'s query builder returns (default: no copy yet). */
  setExistingCopy: (copy: MediaAsset | null) => void;
}

function build(): Mocks {
  let existingCopy: MediaAsset | null = null;
  interface QbMock {
    where: jest.Mock;
    andWhere: jest.Mock;
    getOne: jest.Mock;
  }
  const qb: QbMock = {
    where: jest.fn(() => qb),
    andWhere: jest.fn(() => qb),
    getOne: jest.fn(async () => existingCopy),
  };
  const mediaRepo = {
    findOne: jest.fn(),
    find: jest.fn(async () => []),
    // TypeORM returns generated columns (`@CreateDateColumn`) populated after an
    // insert — the copy path reads `createdAt` off the saved row, so the mock
    // has to fill it the same way or it would test a shape production never sees.
    save: jest.fn(async (a: MediaAsset) => ({
      ...a,
      createdAt: a.createdAt ?? new Date('2026-07-29T00:00:00.000Z'),
    })),
    remove: jest.fn(async (a: MediaAsset) => a),
    create: jest.fn((a: Partial<MediaAsset>) => a as MediaAsset),
    createQueryBuilder: jest.fn(() => qb),
  };
  const contentRepo = {
    findOne: jest.fn(async () => null),
    save: jest.fn(async (c: MediaContent) => c),
    create: jest.fn((c: Partial<MediaContent>) => c as MediaContent),
  };
  const orgRepo = {
    findOne: jest.fn(async () => ({ name: 'Ada Labs' })),
    find: jest.fn(async () => [{ id: 'org-1', name: 'Ada Labs' }]),
  };
  const fonts = {
    toOrgFont: jest.fn(async (a: MediaAsset) => ({
      id: a.id,
      family: a.fontFamily ?? 'X',
      url: 'https://cdn.example/m/tok/' + a.storageKey,
      format: 'woff2',
    })),
  };
  const audit = { record: jest.fn(async () => true) };
  const storage = {
    getObject: jest.fn(async () => FONT_BYTES),
    putObject: jest.fn(async (key: string) => ({ storageKey: key, url: 'u' })),
    deleteObject: jest.fn(async () => undefined),
  };
  const service = new AdminFontsService(
    mediaRepo as never,
    contentRepo as never,
    orgRepo as never,
    fonts as never,
    audit as never,
    storage as never,
  );
  return {
    service,
    mediaRepo,
    contentRepo,
    orgRepo,
    fonts,
    audit,
    storage,
    setExistingCopy: (copy) => {
      existingCopy = copy;
    },
  };
}

/** The `media_assets` row the copy path saved (the last save, after any heal). */
function savedCopy(mediaRepo: Mocks['mediaRepo']): MediaAsset {
  const call = mediaRepo.save.mock.calls.find(
    (c) => (c[0] as MediaAsset).organizationId === PLATFORM_ORG_ID,
  );
  if (!call) throw new Error('no platform-org entry was saved');
  return call[0] as MediaAsset;
}

describe('AdminFontsService.promote (ADR 186 — copy into the platform org)', () => {
  it('copies the bytes into the platform org and leaves the source row untouched', async () => {
    const { service, mediaRepo, contentRepo, storage, audit } = build();
    mediaRepo.findOne.mockResolvedValueOnce(fontRow({ id: 'f1' }));

    const row = await service.promote('f1', ACTOR);

    // Bytes were read from the source object and re-put under a platform key.
    expect(storage.getObject).toHaveBeenCalledWith('org/org-1/media/font-1.woff2');
    const putKey = storage.putObject.mock.calls[0][0] as string;
    expect(putKey.startsWith('org/' + PLATFORM_ORG_ID + '/media/')).toBe(true);
    expect(putKey.endsWith('.woff2')).toBe(true);

    // A platform-owned blob + entry were created.
    const blob = contentRepo.save.mock.calls[0][0] as MediaContent;
    expect(blob.organizationId).toBe(PLATFORM_ORG_ID);
    expect(blob.checksumSha256).toBe('a'.repeat(64));

    const copy = savedCopy(mediaRepo);
    expect(copy.isGlobal).toBe(true);
    expect(copy.status).toBe(MediaAssetStatus.READY);
    expect(copy.contentId).toBe(blob.id);
    expect(copy.fontFamily).toBe('Brand Sans');
    expect(copy.globalFontSource).toEqual(
      expect.objectContaining({
        assetId: 'f1',
        organizationId: 'org-1',
        organizationName: 'Ada Labs',
      }),
    );

    // The source row was never written — it stays an ordinary, deletable font.
    const sourceWrites = mediaRepo.save.mock.calls.filter(
      (c) => (c[0] as MediaAsset).id === 'f1',
    );
    expect(sourceWrites).toHaveLength(0);

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: PlatformAuditAction.PROMOTE_FONT,
        targetType: 'media',
        actorUserId: 'admin-1',
        ip: '203.0.113.7',
        metadata: expect.objectContaining({
          organizationId: 'org-1',
          sourceAssetId: 'f1',
        }),
      }),
    );
    expect(row.platformOwned).toBe(true);
    expect(row.sourceOrgId).toBe('org-1');
    expect(row.family).toBe('Brand Sans');
  });

  it('reuses an existing platform blob for identical bytes instead of re-uploading', async () => {
    const { service, mediaRepo, contentRepo, storage } = build();
    mediaRepo.findOne.mockResolvedValueOnce(fontRow({ id: 'f1' }));
    contentRepo.findOne.mockResolvedValueOnce({
      id: 'blob-existing',
      organizationId: PLATFORM_ORG_ID,
      checksumSha256: 'a'.repeat(64),
      storageKey: 'org/' + PLATFORM_ORG_ID + '/media/blob-existing.woff2',
    } as MediaContent);

    await service.promote('f1', ACTOR);

    expect(storage.putObject).not.toHaveBeenCalled();
    expect(savedCopy(mediaRepo).contentId).toBe('blob-existing');
  });

  it('is idempotent — a source already promoted returns its copy without re-copying', async () => {
    const { service, mediaRepo, storage, audit, setExistingCopy } = build();
    mediaRepo.findOne.mockResolvedValueOnce(fontRow({ id: 'f1' }));
    setExistingCopy(
      fontRow({
        id: 'copy-1',
        organizationId: PLATFORM_ORG_ID,
        isGlobal: true,
        globalFontSource: {
          assetId: 'f1',
          organizationId: 'org-1',
          organizationName: 'Ada Labs',
          promotedAt: '2026-07-29T00:00:00.000Z',
        },
      }),
    );

    const row = await service.promote('f1', ACTOR);

    expect(storage.getObject).not.toHaveBeenCalled();
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(mediaRepo.save).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(row.id).toBe('copy-1');
  });

  it('heals a LEGACY in-place global: copies it, then clears the source flag', async () => {
    const { service, mediaRepo, storage } = build();
    mediaRepo.findOne.mockResolvedValueOnce(fontRow({ id: 'f1', isGlobal: true }));

    await service.promote('f1', ACTOR);

    expect(storage.putObject).toHaveBeenCalledTimes(1);
    expect(savedCopy(mediaRepo).isGlobal).toBe(true);
    const healed = mediaRepo.save.mock.calls.find(
      (c) => (c[0] as MediaAsset).id === 'f1',
    );
    expect(healed).toBeDefined();
    expect((healed?.[0] as MediaAsset).isGlobal).toBe(false);
  });

  it('is a no-op on the platform copy itself (no second copy of a copy)', async () => {
    const { service, mediaRepo, storage } = build();
    mediaRepo.findOne.mockResolvedValueOnce(
      fontRow({ id: 'copy-1', organizationId: PLATFORM_ORG_ID, isGlobal: true }),
    );

    const row = await service.promote('copy-1', ACTOR);

    expect(storage.getObject).not.toHaveBeenCalled();
    expect(mediaRepo.save).not.toHaveBeenCalled();
    expect(row.id).toBe('copy-1');
    expect(row.platformOwned).toBe(true);
  });

  it('404s a non-FONT asset', async () => {
    const { service, mediaRepo, storage } = build();
    mediaRepo.findOne.mockResolvedValueOnce(
      fontRow({ id: 'img', mediaType: MediaType.IMAGE }),
    );
    await expect(service.promote('img', ACTOR)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('404s a missing asset', async () => {
    const { service, mediaRepo } = build();
    mediaRepo.findOne.mockResolvedValueOnce(null);
    await expect(service.promote('nope', ACTOR)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('400s a font that is not yet READY (never advertise a mid-upload font platform-wide)', async () => {
    const { service, mediaRepo, storage } = build();
    mediaRepo.findOne.mockResolvedValueOnce(
      fontRow({ id: 'f1', status: MediaAssetStatus.PROCESSING }),
    );
    await expect(service.promote('f1', ACTOR)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('400s a font with no stored object (nothing to copy)', async () => {
    const { service, mediaRepo } = build();
    mediaRepo.findOne.mockResolvedValueOnce(fontRow({ id: 'f1', storageKey: null }));
    await expect(service.promote('f1', ACTOR)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('AdminFontsService.demote', () => {
  it('deletes the platform copy and audits with the ORIGIN org from the snapshot', async () => {
    const { service, mediaRepo, audit } = build();
    mediaRepo.findOne.mockResolvedValueOnce(
      fontRow({
        id: 'copy-1',
        organizationId: PLATFORM_ORG_ID,
        isGlobal: true,
        globalFontSource: {
          assetId: 'f1',
          organizationId: 'org-9',
          organizationName: 'Studio Nine',
          promotedAt: '2026-07-29T00:00:00.000Z',
        },
      }),
    );

    await service.demote('copy-1', ACTOR);

    expect(mediaRepo.remove).toHaveBeenCalledTimes(1);
    expect((mediaRepo.remove.mock.calls[0][0] as MediaAsset).id).toBe('copy-1');
    expect(mediaRepo.save).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: PlatformAuditAction.DEMOTE_FONT,
        targetId: 'copy-1',
        metadata: expect.objectContaining({ organizationId: 'org-9' }),
      }),
    );
  });

  it('clears the flag (never deletes) on a LEGACY in-place global', async () => {
    const { service, mediaRepo, audit } = build();
    mediaRepo.findOne.mockResolvedValueOnce(fontRow({ id: 'f1', isGlobal: true }));

    await service.demote('f1', ACTOR);

    expect(mediaRepo.remove).not.toHaveBeenCalled();
    expect((mediaRepo.save.mock.calls[0][0] as MediaAsset).isGlobal).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: PlatformAuditAction.DEMOTE_FONT }),
    );
  });

  it('is idempotent — demoting an ordinary non-global font is a no-op', async () => {
    const { service, mediaRepo, audit } = build();
    mediaRepo.findOne.mockResolvedValueOnce(fontRow({ id: 'f1', isGlobal: false }));
    await service.demote('f1', ACTOR);
    expect(mediaRepo.save).not.toHaveBeenCalled();
    expect(mediaRepo.remove).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('AdminFontsService.listGlobal', () => {
  it('projects a platform copy with its provenance, preferring the LIVE org name', async () => {
    const { service, mediaRepo, orgRepo } = build();
    mediaRepo.find.mockResolvedValueOnce([
      fontRow({
        id: 'copy-1',
        organizationId: PLATFORM_ORG_ID,
        isGlobal: true,
        fontFamily: 'Vewport Display',
        globalFontSource: {
          assetId: 'f1',
          organizationId: 'org-9',
          organizationName: 'Studio Nine (old name)',
          promotedAt: '2026-07-29T00:00:00.000Z',
        },
      }),
    ]);
    orgRepo.find.mockResolvedValueOnce([{ id: 'org-9', name: 'Studio Nine' }]);

    const rows = await service.listGlobal();

    expect(mediaRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isGlobal: true,
          mediaType: MediaType.FONT,
          status: MediaAssetStatus.READY,
        },
      }),
    );
    expect(rows).toEqual([
      expect.objectContaining({
        id: 'copy-1',
        family: 'Vewport Display',
        sourceOrgId: 'org-9',
        sourceOrgName: 'Studio Nine',
        sourceOrgExists: true,
        platformOwned: true,
      }),
    ]);
  });

  it('falls back to the snapshotted name once the source org is GONE (the ADR 186 case)', async () => {
    const { service, mediaRepo, orgRepo } = build();
    mediaRepo.find.mockResolvedValueOnce([
      fontRow({
        id: 'copy-1',
        organizationId: PLATFORM_ORG_ID,
        isGlobal: true,
        globalFontSource: {
          assetId: 'f1',
          organizationId: 'org-gone',
          organizationName: 'Closed Studio',
          promotedAt: '2026-07-29T00:00:00.000Z',
        },
      }),
    ]);
    orgRepo.find.mockResolvedValueOnce([]);
    orgRepo.findOne.mockResolvedValueOnce(null);

    const rows = await service.listGlobal();

    expect(rows[0]).toEqual(
      expect.objectContaining({
        sourceOrgId: 'org-gone',
        sourceOrgName: 'Closed Studio',
        sourceOrgExists: false,
        platformOwned: true,
      }),
    );
  });

  it('flags a legacy in-place global as NOT platform-owned', async () => {
    const { service, mediaRepo, orgRepo } = build();
    mediaRepo.find.mockResolvedValueOnce([
      fontRow({ id: 'g1', organizationId: 'org-9', isGlobal: true }),
    ]);
    orgRepo.find.mockResolvedValueOnce([{ id: 'org-9', name: 'Studio Nine' }]);

    const rows = await service.listGlobal();

    expect(rows[0]).toEqual(
      expect.objectContaining({
        id: 'g1',
        sourceOrgId: 'org-9',
        platformOwned: false,
        sourceOrgExists: true,
      }),
    );
  });
});
