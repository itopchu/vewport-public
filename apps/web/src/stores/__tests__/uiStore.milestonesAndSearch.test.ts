import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useUIStore } from '@/stores/uiStore';

/**
 * Focused tests for the Phase 5 (ADR 192) uiStore additions: peak-end
 * milestone flags (mirrors `tourCompletion`'s "fires once, ever" contract)
 * and per-section recent-search history (mirrors `viewModes`'s per-section
 * keying).
 */

function resetStore(): void {
  useUIStore.setState({
    milestonesSeen: {},
    recentSearches: {},
  });
}

beforeEach(resetStore);
afterEach(resetStore);

describe('uiStore milestones', () => {
  it('a milestone is unseen until explicitly marked', () => {
    expect(useUIStore.getState().isMilestoneSeen('first-playlist-published')).toBe(false);
  });

  it('markMilestoneSeen flips isMilestoneSeen for that id only', () => {
    useUIStore.getState().markMilestoneSeen('first-playlist-published');
    const s = useUIStore.getState();
    expect(s.isMilestoneSeen('first-playlist-published')).toBe(true);
    // Sibling milestones are untouched.
    expect(s.isMilestoneSeen('first-schedule-live')).toBe(false);
    expect(s.isMilestoneSeen('tour-completed')).toBe(false);
  });

  it('fires once, never twice: a producer\'s guard-then-mark pattern never re-triggers', () => {
    // Mirrors the exact call-site idiom used at every consumer (playlists
    // page, schedules page, TourEngine): check-then-mark, guarding the
    // dialog behind the check.
    let dialogShowCount = 0;
    const maybeShow = (): void => {
      if (useUIStore.getState().isMilestoneSeen('tour-completed')) return;
      useUIStore.getState().markMilestoneSeen('tour-completed');
      dialogShowCount += 1;
    };
    maybeShow(); // first genuine completion
    maybeShow(); // a second completion attempt (e.g. designer sub-tour reusing the same path)
    maybeShow();
    expect(dialogShowCount).toBe(1);
    expect(useUIStore.getState().isMilestoneSeen('tour-completed')).toBe(true);
  });

  it('milestonesSeen is part of the persisted (partialized) slice', () => {
    useUIStore.getState().markMilestoneSeen('first-schedule-live');
    const { partialize } = useUIStore.persist.getOptions();
    expect(partialize).toBeDefined();
    const slice = partialize!(useUIStore.getState()) as Record<string, unknown>;
    expect(slice.milestonesSeen).toEqual({ 'first-schedule-live': true });
  });
});

describe('uiStore recent searches', () => {
  it('addRecentSearch records the newest term first for its section', () => {
    useUIStore.getState().addRecentSearch('schedules', 'weekly promo');
    expect(useUIStore.getState().recentSearches.schedules).toEqual(['weekly promo']);
  });

  it('is a no-op for a blank or whitespace-only query', () => {
    useUIStore.getState().addRecentSearch('schedules', '   ');
    expect(useUIStore.getState().recentSearches.schedules ?? []).toEqual([]);
  });

  it('trims before storing', () => {
    useUIStore.getState().addRecentSearch('schedules', '  lobby  ');
    expect(useUIStore.getState().recentSearches.schedules).toEqual(['lobby']);
  });

  it('dedupes case-insensitively, moving the repeat to the front', () => {
    useUIStore.getState().addRecentSearch('designs', 'Menu');
    useUIStore.getState().addRecentSearch('designs', 'Promo');
    useUIStore.getState().addRecentSearch('designs', 'menu');
    expect(useUIStore.getState().recentSearches.designs).toEqual(['menu', 'Promo']);
  });

  it('caps at RECENT_SEARCHES_MAX, dropping the oldest', () => {
    const s = useUIStore.getState();
    s.addRecentSearch('media', 'a');
    s.addRecentSearch('media', 'b');
    s.addRecentSearch('media', 'c');
    s.addRecentSearch('media', 'd');
    s.addRecentSearch('media', 'e');
    s.addRecentSearch('media', 'f'); // pushes 'a' out
    expect(useUIStore.getState().recentSearches.media).toEqual(['f', 'e', 'd', 'c', 'b']);
    expect(useUIStore.getState().recentSearches.media).toHaveLength(5);
  });

  it('sections are independent', () => {
    useUIStore.getState().addRecentSearch('designs', 'promo');
    useUIStore.getState().addRecentSearch('schedules', 'lobby');
    const s = useUIStore.getState();
    expect(s.recentSearches.designs).toEqual(['promo']);
    expect(s.recentSearches.schedules).toEqual(['lobby']);
  });

  it('clearRecentSearches empties only the given section', () => {
    const s = useUIStore.getState();
    s.addRecentSearch('designs', 'promo');
    s.addRecentSearch('schedules', 'lobby');
    s.clearRecentSearches('designs');
    expect(useUIStore.getState().recentSearches.designs).toEqual([]);
    expect(useUIStore.getState().recentSearches.schedules).toEqual(['lobby']);
  });

  it('recentSearches is part of the persisted (partialized) slice', () => {
    useUIStore.getState().addRecentSearch('media', 'lobby');
    const { partialize } = useUIStore.persist.getOptions();
    expect(partialize).toBeDefined();
    const slice = partialize!(useUIStore.getState()) as Record<string, unknown>;
    expect(slice.recentSearches).toEqual({ media: ['lobby'] });
  });
});
