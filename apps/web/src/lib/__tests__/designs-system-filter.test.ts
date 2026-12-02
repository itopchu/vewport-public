import { describe, expect, it } from 'vitest';
import type { Design } from '@vewport/shared-types';
import {
  GAP_TAG,
  INTERNAL_NS_PREFIX,
  isGapDesign,
  isInternalTag,
  isSystemDesign,
  visibleDesignTags,
} from '@/lib/designs-api';

/**
 * Builds a minimal Design with only the fields the system/internal
 * filter helpers read. Everything else is filler — the helpers are
 * presentation-only and never touch canvas/version data.
 */
function makeDesign(overrides: Partial<Design> = {}): Design {
  return {
    id: 'd1',
    organizationId: 'org1',
    name: 'Welcome Screen',
    description: null,
    tags: [],
    width: 1920,
    height: 1080,
    status: 'draft' as Design['status'],
    isSample: false,
    thumbnailUrl: null,
    currentVersion: 1,
    canvasData: null,
    animationData: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdById: null,
    lastEditedById: null,
    ...overrides,
  };
}

describe('isInternalTag', () => {
  it('flags `__`-prefixed tags', () => {
    expect(isInternalTag(GAP_TAG)).toBe(true);
    expect(isInternalTag(INTERNAL_NS_PREFIX + 'anything')).toBe(true);
  });

  it('leaves customer tags alone', () => {
    expect(isInternalTag('promo')).toBe(false);
    expect(isInternalTag('summer-2026')).toBe(false);
    // A single leading underscore is NOT the internal namespace.
    expect(isInternalTag('_draft')).toBe(false);
  });
});

describe('isSystemDesign', () => {
  it('flags the gap design by its `__gap__` tag', () => {
    expect(isSystemDesign(makeDesign({ tags: [GAP_TAG] }))).toBe(true);
  });

  it('flags any future `__`-namespaced tag', () => {
    expect(isSystemDesign(makeDesign({ tags: ['promo', '__internal__'] }))).toBe(
      true,
    );
  });

  it('flags a design whose internal name uses the `__` namespace', () => {
    expect(isSystemDesign(makeDesign({ name: '__gap__', tags: [] }))).toBe(true);
  });

  it('does not flag ordinary customer designs', () => {
    expect(isSystemDesign(makeDesign({ name: 'Welcome', tags: ['promo'] }))).toBe(
      false,
    );
    expect(isSystemDesign(makeDesign())).toBe(false);
  });

  it('agrees with isGapDesign for the gap slide', () => {
    const gap = makeDesign({ tags: [GAP_TAG] });
    expect(isGapDesign(gap)).toBe(true);
    expect(isSystemDesign(gap)).toBe(true);
  });
});

describe('visibleDesignTags', () => {
  it('strips internal tags but keeps customer tags in order', () => {
    expect(visibleDesignTags(['promo', GAP_TAG, 'summer'])).toEqual([
      'promo',
      'summer',
    ]);
  });

  it('returns an empty list when only internal tags are present', () => {
    expect(visibleDesignTags([GAP_TAG])).toEqual([]);
  });

  it('returns customer tags untouched when there are no internal tags', () => {
    expect(visibleDesignTags(['a', 'b'])).toEqual(['a', 'b']);
  });
});
