import { describe, expect, it } from 'vitest';
import type { OptimizedImageVariants } from '@vewport/shared-types';

import {
  DISPLAY_ZOOM_HEADROOM,
  displayTargetWidthPx,
  pickDisplayVariantUrl,
} from '../src/media-variant-picker';

describe('displayTargetWidthPx', () => {
  it('applies the zoom headroom multiplier to a positive box width', () => {
    expect(displayTargetWidthPx(600)).toBe(600 * DISPLAY_ZOOM_HEADROOM);
  });

  it('falls back to the smallest optimizer rung for a zero/invalid box width', () => {
    expect(displayTargetWidthPx(0)).toBe(480);
    expect(displayTargetWidthPx(-10)).toBe(480);
    expect(displayTargetWidthPx(Number.NaN)).toBe(480);
  });
});

describe('pickDisplayVariantUrl', () => {
  it('returns null when there is no manifest at all', () => {
    expect(pickDisplayVariantUrl(undefined, 800)).toBeNull();
    expect(pickDisplayVariantUrl(null, 800)).toBeNull();
  });

  it('returns null when both format maps are empty', () => {
    const variants: OptimizedImageVariants = {};
    expect(pickDisplayVariantUrl(variants, 800)).toBeNull();
  });

  it('prefers webp over avif at the same rung', () => {
    const variants: OptimizedImageVariants = {
      webp: { 1280: 'https://cdn/x-1280.webp' },
      avif: { 1280: 'https://cdn/x-1280.avif' },
    };
    expect(pickDisplayVariantUrl(variants, 1000)).toBe(
      'https://cdn/x-1280.webp',
    );
  });

  it('falls back to avif when webp has no sufficient rung', () => {
    const variants: OptimizedImageVariants = {
      webp: {},
      avif: { 1280: 'https://cdn/x-1280.avif' },
    };
    expect(pickDisplayVariantUrl(variants, 1000)).toBe(
      'https://cdn/x-1280.avif',
    );
  });

  it('picks the smallest rung that is >= the target width', () => {
    const variants: OptimizedImageVariants = {
      webp: {
        480: 'https://cdn/x-480.webp',
        768: 'https://cdn/x-768.webp',
        1280: 'https://cdn/x-1280.webp',
        1920: 'https://cdn/x-1920.webp',
      },
    };
    expect(pickDisplayVariantUrl(variants, 700)).toBe(
      'https://cdn/x-768.webp',
    );
  });

  it('the 1280 rung wins for a typical ~600px slot with the 2x headroom', () => {
    const variants: OptimizedImageVariants = {
      webp: {
        480: 'https://cdn/x-480.webp',
        768: 'https://cdn/x-768.webp',
        1280: 'https://cdn/x-1280.webp',
        1920: 'https://cdn/x-1920.webp',
      },
    };
    const target = displayTargetWidthPx(600);
    expect(pickDisplayVariantUrl(variants, target)).toBe(
      'https://cdn/x-1280.webp',
    );
  });

  it('returns the largest available rung when every rung is smaller than the target', () => {
    const variants: OptimizedImageVariants = {
      webp: {
        480: 'https://cdn/x-480.webp',
        768: 'https://cdn/x-768.webp',
      },
    };
    expect(pickDisplayVariantUrl(variants, 4000)).toBe(
      'https://cdn/x-768.webp',
    );
  });

  it('skips sparse/missing entries within a format map', () => {
    const variants: OptimizedImageVariants = {
      webp: { 1920: 'https://cdn/x-1920.webp' },
    };
    // 480/768/1280 absent — must not throw and must still resolve to 1920.
    expect(pickDisplayVariantUrl(variants, 100)).toBe(
      'https://cdn/x-1920.webp',
    );
  });
});
