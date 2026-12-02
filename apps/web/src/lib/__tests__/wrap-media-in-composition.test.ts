import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CompositionStatus, type Composition, type MediaAsset } from '@vewport/shared-types';
import { createComposition, savePlacements } from '../compositions-api';
import { wrapMediaInComposition } from '../wrap-media-in-composition';

vi.mock('../compositions-api', () => ({ createComposition: vi.fn(), savePlacements: vi.fn() }));

const composition: Composition = {
  id: 'composition-1', organizationId: 'org-1', name: 'Image', description: null,
  canvasW: 1920, canvasH: 1080, backgroundColor: null, placements: [], audioTrack: null,
  thumbnailUrl: null, status: CompositionStatus.DRAFT, currentVersion: 4, isAuto: false,
  createdById: null, lastEditedById: null, createdAt: '2026-11-05T00:00:00.000Z', updatedAt: '2026-11-05T00:00:00.000Z',
};

// This API-client mock needs only the media descriptor consumed by the wrapper.
const asset = (width: number | null, height: number | null): MediaAsset =>
  ({ id: 'media-1', originalName: 'Image', width, height } as MediaAsset);

describe('playlist media wrapper canvas admission', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(createComposition).mockResolvedValue(composition);
    vi.mocked(savePlacements).mockResolvedValue(composition);
  });

  it.each([
    [64, 48, 320, 240], [48, 64, 320, 427], [1, 1, 320, 320],
    [1920, 1080, 1920, 1080], [15360, 8640, 7680, 4320],
    [32000, 1, 7680, 240], [1, 32000, 320, 4320],
  ])('admits %s×%s as %s×%s without cropping or stretching', async (w, h, canvasW, canvasH) => {
    await expect(wrapMediaInComposition(asset(w, h))).resolves.toBe(composition.id);
    expect(createComposition).toHaveBeenCalledTimes(1);
    expect(createComposition).toHaveBeenCalledWith({ name: 'Image', canvasW, canvasH });
    expect(savePlacements).toHaveBeenCalledTimes(1);
    expect(savePlacements).toHaveBeenCalledWith(composition.id, {
      expectedVersion: 4,
      placements: [expect.objectContaining({
        transform: { x: 0, y: 0, w: canvasW, h: canvasH, rotation: 0, zIndex: 0 },
        content: { kind: 'media', mediaAssetId: 'media-1' }, fitMode: 'contain',
      })],
    });
  });

  it.each([[null, 48], [64, null], [0, 48], [-1, 48], [64.5, 48], [Infinity, 48], [NaN, 48], [Number.MAX_SAFE_INTEGER + 1, 48]])(
    'uses a complete safe fallback for invalid dimensions %s×%s', async (w, h) => {
      await wrapMediaInComposition(asset(w, h));
      expect(createComposition).toHaveBeenCalledWith({ name: 'Image', canvasW: 1920, canvasH: 1080 });
    },
  );

  it('propagates refused composition creation without saving placements', async () => {
    vi.mocked(createComposition).mockRejectedValue(new Error('Admission refused'));
    await expect(wrapMediaInComposition(asset(64, 48))).rejects.toThrow('Admission refused');
    expect(savePlacements).not.toHaveBeenCalled();
  });
});
