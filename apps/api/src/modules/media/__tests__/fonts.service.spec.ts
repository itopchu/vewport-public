import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { MediaAssetStatus, MediaType } from '@vewport/shared-types';
import { FontsService } from '../services/fonts.service';
import type { MediaAsset } from '../entities/media-asset.entity';

const ORG_ID = 'org-1';
const USER_ID = 'user-1';

function fontRow(p: Partial<MediaAsset>): MediaAsset {
  return {
    id: 'font-1',
    organizationId: ORG_ID,
    mediaType: MediaType.FONT,
    status: MediaAssetStatus.READY,
    mimeType: 'font/woff2',
    storageKey: 'org/org-1/media/font-1.woff2',
    originalName: 'Brand-Regular.woff2',
    fontFamily: 'Brand Sans',
    ...p,
  } as MediaAsset;
}

interface Mocks {
  service: FontsService;
  mediaRepo: { find: jest.Mock };
  media: { create: jest.Mock; findOne: jest.Mock; remove: jest.Mock };
  signer: { signKey: jest.Mock };
}

function build(): Mocks {
  const mediaRepo = { find: jest.fn(async () => []) };
  const media = {
    create: jest.fn(),
    findOne: jest.fn(),
    remove: jest.fn(async () => undefined),
  };
  const signer = {
    signKey: jest.fn(async (key: string) => 'https://cdn.example/m/tok/' + key),
  };
  const service = new FontsService(
    mediaRepo as never,
    media as never,
    signer as never,
  );
  return { service, mediaRepo, media, signer };
}

function fontFile(name: string, mimetype: string): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname: name,
    encoding: '7bit',
    mimetype,
    size: 128,
    buffer: Buffer.concat([Buffer.from('wOF2', 'latin1'), Buffer.alloc(64, 0)]),
    stream: undefined as never,
    destination: '',
    filename: '',
    path: '',
  };
}

describe('FontsService.listOrgFonts', () => {
  it('is tenant-scoped to READY FONT rows and projects each to OrgFont', async () => {
    const { service, mediaRepo, signer } = build();
    mediaRepo.find.mockResolvedValueOnce([
      fontRow({
        id: 'f1',
        mimeType: 'font/woff2',
        fontFamily: 'Brand Sans',
        storageKey: 'org/org-1/media/f1.woff2',
      }),
      fontRow({
        id: 'f2',
        mimeType: 'font/ttf',
        storageKey: 'org/org-1/media/f2.ttf',
        fontFamily: null,
        originalName: 'Fancy-Serif.ttf',
      }),
    ]);

    const fonts = await service.listOrgFonts(ORG_ID);

    // Org + FONT + READY filter.
    expect(mediaRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: ORG_ID,
          mediaType: MediaType.FONT,
          status: MediaAssetStatus.READY,
        },
      }),
    );
    expect(fonts).toEqual([
      {
        id: 'f1',
        family: 'Brand Sans',
        url: 'https://cdn.example/m/tok/org/org-1/media/f1.woff2',
        format: 'woff2',
      },
      {
        // family falls back to the filename stem when font_family is null.
        id: 'f2',
        family: 'Fancy-Serif',
        url: 'https://cdn.example/m/tok/org/org-1/media/f2.ttf',
        format: 'ttf',
      },
    ]);
    expect(signer.signKey).toHaveBeenCalledTimes(2);
  });

  it('skips a FONT row with no bucket object (unsignable)', async () => {
    const { service, mediaRepo } = build();
    // First call (org arm) → the bad row; second call (global arm) → none.
    mediaRepo.find.mockResolvedValueOnce([fontRow({ id: 'bad', storageKey: null })]);
    mediaRepo.find.mockResolvedValueOnce([]);
    expect(await service.listOrgFonts(ORG_ID)).toEqual([]);
  });

  it('UNIONS global fonts (ADR 185): a font promoted from another org is delivered here', async () => {
    const { service, mediaRepo } = build();
    // org arm → none of this org's own; global arm → a font promoted from org-2.
    mediaRepo.find.mockResolvedValueOnce([]);
    mediaRepo.find.mockResolvedValueOnce([
      fontRow({
        id: 'g1',
        organizationId: 'org-2',
        isGlobal: true,
        fontFamily: 'Vewport Display',
        mimeType: 'font/woff2',
        storageKey: 'org/org-2/media/g1.woff2',
      }),
    ]);

    const fonts = await service.listOrgFonts(ORG_ID);

    // The global arm is scoped to isGlobal=true (never a bare-org bypass).
    expect(mediaRepo.find).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          isGlobal: true,
          mediaType: MediaType.FONT,
          status: MediaAssetStatus.READY,
        },
      }),
    );
    expect(fonts).toEqual([
      {
        id: 'g1',
        family: 'Vewport Display',
        url: 'https://cdn.example/m/tok/org/org-2/media/g1.woff2',
        format: 'woff2',
      },
    ]);
  });

  it("an org's OWN font wins over a global of the same family (org precedence)", async () => {
    const { service, mediaRepo } = build();
    mediaRepo.find.mockResolvedValueOnce([
      fontRow({
        id: 'own',
        fontFamily: 'Brand Sans',
        storageKey: 'org/org-1/media/own.woff2',
      }),
    ]);
    mediaRepo.find.mockResolvedValueOnce([
      fontRow({
        id: 'global-dup',
        organizationId: 'org-2',
        isGlobal: true,
        fontFamily: 'Brand Sans', // same family name as the org's own
        storageKey: 'org/org-2/media/global-dup.woff2',
      }),
    ]);

    const fonts = await service.listOrgFonts(ORG_ID);

    // Only the org's own row survives the family dedupe.
    expect(fonts).toEqual([
      {
        id: 'own',
        family: 'Brand Sans',
        url: 'https://cdn.example/m/tok/org/org-1/media/own.woff2',
        format: 'woff2',
      },
    ]);
  });
});

describe('FontsService.addFont', () => {
  it('delegates to MediaService.create with the family and returns the OrgFont', async () => {
    const { service, media } = build();
    media.create.mockResolvedValueOnce({
      asset: fontRow({ id: 'new', fontFamily: 'Acme Brand', mimeType: 'font/woff2' }),
      duplicate: false,
    });

    const font = await service.addFont(
      ORG_ID,
      USER_ID,
      fontFile('acme.woff2', 'font/woff2'),
      'Acme Brand',
    );

    expect(media.create).toHaveBeenCalledWith(
      ORG_ID,
      USER_ID,
      expect.objectContaining({ originalname: 'acme.woff2' }),
      undefined,
      'Acme Brand',
    );
    expect(font).toEqual({
      id: 'new',
      family: 'Acme Brand',
      url: 'https://cdn.example/m/tok/org/org-1/media/font-1.woff2',
      format: 'woff2',
    });
  });

  it('rejects an empty family without touching MediaService', async () => {
    const { service, media } = build();
    await expect(
      service.addFont(ORG_ID, USER_ID, fontFile('x.woff2', 'font/woff2'), '   '),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(media.create).not.toHaveBeenCalled();
  });
});

describe('FontsService.deleteFont', () => {
  it('deletes a FONT asset org-scoped', async () => {
    const { service, media } = build();
    media.findOne.mockResolvedValueOnce(fontRow({ id: 'f9' }));

    await service.deleteFont(ORG_ID, 'f9');

    expect(media.findOne).toHaveBeenCalledWith(ORG_ID, 'f9');
    expect(media.remove).toHaveBeenCalledWith(ORG_ID, 'f9');
  });

  it('refuses to delete a non-font asset (never a media-library bypass)', async () => {
    const { service, media } = build();
    media.findOne.mockResolvedValueOnce(
      fontRow({ id: 'img', mediaType: MediaType.IMAGE }),
    );

    await expect(service.deleteFont(ORG_ID, 'img')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(media.remove).not.toHaveBeenCalled();
  });

  it('refuses to delete a GLOBAL font an org merely inherits (ADR 185, only an admin can demote)', async () => {
    const { service, media } = build();
    media.findOne.mockResolvedValueOnce(fontRow({ id: 'gf', isGlobal: true }));

    await expect(service.deleteFont(ORG_ID, 'gf')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(media.remove).not.toHaveBeenCalled();
  });
});
