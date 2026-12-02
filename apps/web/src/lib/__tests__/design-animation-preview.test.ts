import { describe, it, expect } from 'vitest';
import {
  AnimationCategory,
  type AnimationSpec,
  type DesignAnimations,
} from '@vewport/animation-engine';
import type {
  Design,
  DesignData,
  DesignTemplate,
} from '@vewport/shared-types';
import {
  classifyAnimations,
  designToRenderData,
  isAnimated,
  loadRenderData,
  templateToRenderData,
} from '@/lib/design-animation-preview';

function presetSpec(category: AnimationCategory): AnimationSpec {
  return {
    kind: 'preset',
    preset: category === AnimationCategory.EXIT ? 'fade-out' : 'fade-in',
    category,
    durationMs: 400,
    delayMs: 0,
    easing: 'ease-out',
  } as AnimationSpec;
}

function designData(animations: DesignAnimations | null): DesignData {
  return {
    version: 1,
    width: 1920,
    height: 1080,
    backgroundColor: '#000000',
    canvasJSON: { objects: [] },
    layerConfig: [],
    animationConfig: {},
    animations,
    metadata: { lastModified: '2026-05-21T00:00:00.000Z', engineVersion: '0.1.0' },
  };
}

describe('classifyAnimations', () => {
  it('reports nothing for a design with no animation map', () => {
    expect(classifyAnimations(designData(null))).toEqual({
      hasEntrance: false,
      hasEmphasis: false,
    });
    expect(classifyAnimations(null)).toEqual({
      hasEntrance: false,
      hasEmphasis: false,
    });
  });

  it('detects an entrance preset', () => {
    const data = designData({
      byElementId: { el1: { entrance: presetSpec(AnimationCategory.ENTRANCE) } },
    });
    expect(classifyAnimations(data)).toEqual({
      hasEntrance: true,
      hasEmphasis: false,
    });
  });

  it('detects emphasis presets and ignores exit-only designs', () => {
    const emphasisOnly = designData({
      byElementId: {
        el1: { emphasis: [presetSpec(AnimationCategory.EMPHASIS)] },
      },
    });
    expect(classifyAnimations(emphasisOnly)).toEqual({
      hasEntrance: false,
      hasEmphasis: true,
    });

    const exitOnly = designData({
      byElementId: { el1: { exit: presetSpec(AnimationCategory.EXIT) } },
    });
    expect(classifyAnimations(exitOnly)).toEqual({
      hasEntrance: false,
      hasEmphasis: false,
    });
  });

  it('treats an empty emphasis array as no emphasis', () => {
    const data = designData({ byElementId: { el1: { emphasis: [] } } });
    expect(classifyAnimations(data).hasEmphasis).toBe(false);
  });

  it('isAnimated is true when any category is present', () => {
    expect(isAnimated({ hasEntrance: false, hasEmphasis: false })).toBe(false);
    expect(isAnimated({ hasEntrance: true, hasEmphasis: false })).toBe(true);
    expect(isAnimated({ hasEntrance: false, hasEmphasis: true })).toBe(true);
  });
});

describe('designToRenderData', () => {
  it('returns null when the design has no canvas data', () => {
    expect(designToRenderData({ canvasData: null } as Design)).toBeNull();
  });

  it('prefers the animation map embedded in canvasData', () => {
    const embedded: DesignAnimations = {
      byElementId: { el1: { entrance: presetSpec(AnimationCategory.ENTRANCE) } },
    };
    const sibling: DesignAnimations = { byElementId: {} };
    const result = designToRenderData({
      canvasData: designData(embedded),
      animationData: sibling,
    } as Design);
    expect(result?.animations).toBe(embedded);
  });

  it('falls back to the sibling animationData when canvasData has none', () => {
    const sibling: DesignAnimations = {
      byElementId: { el1: { entrance: presetSpec(AnimationCategory.ENTRANCE) } },
    };
    const result = designToRenderData({
      canvasData: designData(null),
      animationData: sibling,
    } as Design);
    expect(result?.animations).toBe(sibling);
  });
});

describe('templateToRenderData', () => {
  it('returns the canvasData carried on the template', () => {
    const data = designData(null);
    expect(templateToRenderData({ canvasData: data } as DesignTemplate)).toBe(
      data,
    );
  });
});

describe('loadRenderData', () => {
  it('invokes the loader once and caches the result', async () => {
    let calls = 0;
    const data = designData(null);
    const loader = async (): Promise<DesignData> => {
      calls += 1;
      return data;
    };

    const first = await loadRenderData('design:cache-a@v1', loader);
    const second = await loadRenderData('design:cache-a@v1', loader);

    expect(first).toBe(data);
    expect(second).toBe(data);
    expect(calls).toBe(1);
  });

  it('de-duplicates concurrent loads of the same key', async () => {
    let calls = 0;
    const loader = async (): Promise<DesignData> => {
      calls += 1;
      return designData(null);
    };

    const [a, b] = await Promise.all([
      loadRenderData('design:cache-b@v1', loader),
      loadRenderData('design:cache-b@v1', loader),
    ]);

    expect(a).toBe(b);
    expect(calls).toBe(1);
  });

  it('resolves to null and does not cache a rejected load', async () => {
    let calls = 0;
    const failing = async (): Promise<DesignData | null> => {
      calls += 1;
      throw new Error('network down');
    };

    const failed = await loadRenderData('design:cache-c@v1', failing);
    expect(failed).toBeNull();

    // A later attempt retries because the failed entry was dropped.
    const data = designData(null);
    const recovered = await loadRenderData(
      'design:cache-c@v1',
      async () => data,
    );
    expect(recovered).toBe(data);
    expect(calls).toBe(1);
  });
});
