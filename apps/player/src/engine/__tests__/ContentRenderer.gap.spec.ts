import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Screen } from '@vewport/shared-types';

/**
 * ContentRenderer — the designed "known failure" states.
 *
 * Two business-visible holes are covered here:
 *   - MODES 18/19: a playlist slot whose asset is dead paints nothing. The
 *     runner reports the gap and this renderer fills it with the SAME designed
 *     placeholder card the idle screen uses — BEHIND the item layers, so
 *     healthy content always covers it completely.
 *   - MODE 23: on watchdog disarm the engine calls `renderPlaceholder` with a
 *     "Content unavailable" sub-line, so a wedged screen reads as a known
 *     state rather than a frozen TV.
 */

vi.mock('@vewport/renderer', () => ({
  renderCompositionToDOM: vi.fn((_composition, mount) => {
    const root = document.createElement('div');
    root.dataset['scRole'] = 'composition-root';
    mount.appendChild(root);
    return {
      apply: vi.fn(),
      replayMedia: vi.fn(),
      getPlacementCount: vi.fn(() => 0),
      dispose: vi.fn(() => {
        if (root.parentNode) root.parentNode.removeChild(root);
      }),
    };
  }),
  ensureFontsReady: vi.fn(() => Promise.resolve()),
  renderDesignToDOM: vi.fn(() => ({
    stage: document.createElement('div'),
    dispose: vi.fn(),
    update: vi.fn(),
    getElementById: vi.fn(() => null),
  })),
  runTransition: vi.fn(() => Promise.resolve()),
  renderLivestreamToDOM: vi.fn((_url: string, mount: HTMLElement) => ({
    el: mount,
    dispose: vi.fn(),
  })),
}));

vi.mock('@vewport/animation-engine', () => ({
  AnimationCategory: {},
  playAnimation: vi.fn(),
  playDesignAnimations: vi.fn(),
  playEmphasisLoop: vi.fn(() => ({ kill: vi.fn() })),
}));

// Imported after the mocks are registered.
import { ContentRenderer } from '../ContentRenderer';

const SCREEN = { name: 'Lobby Display' } as unknown as Screen;

function gapEl(mount: HTMLElement): HTMLElement | null {
  return mount.querySelector<HTMLElement>('[data-sc-role="content-gap"]');
}

describe('ContentRenderer — asset-gap backdrop + unavailable placeholder', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T09:00:00'));
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
    vi.useRealTimers();
  });

  it('mounts the placeholder card BEHIND content when a gap is reported', () => {
    const cr = new ContentRenderer({ mount });
    cr.renderPlaceholder(SCREEN);
    expect(gapEl(mount)).toBeNull();

    cr.setContentGap(true);
    const gap = gapEl(mount);
    expect(gap).not.toBeNull();
    // Behind every playlist item layer (which sit at z-index 1).
    expect(gap?.style.zIndex).toBe('0');
    // …and that whole ladder is PRIVATE to the content root: it carries an
    // explicit z-index, so it is its own stacking context and an item layer
    // can never out-rank the overlay root (identify / watermark / lock card).
    const contentRoot = mount.querySelector<HTMLElement>(
      '[data-sc-role="content-root"]',
    );
    const overlayRoot = mount.querySelector<HTMLElement>(
      '[data-sc-role="overlay-root"]',
    );
    expect(contentRoot?.style.zIndex).toBe('0');
    expect(overlayRoot?.style.zIndex).toBe('1');
    expect(gap?.style.pointerEvents).toBe('none');
    // Reuses the designed card: screen name + a plain, non-technical line.
    expect(gap?.textContent ?? '').toContain('Lobby Display');
    expect(gap?.textContent ?? '').toContain('Content unavailable');

    cr.unmount();
  });

  it('is idempotent while the gap persists and removes cleanly when it clears', () => {
    const cr = new ContentRenderer({ mount });
    cr.renderPlaceholder(SCREEN);

    cr.setContentGap(true);
    const first = gapEl(mount);
    cr.setContentGap(true);
    expect(gapEl(mount)).toBe(first);

    cr.setContentGap(false);
    expect(gapEl(mount)).toBeNull();

    // The card's clock interval went with it — a detached node must not tick.
    const frozen = first?.textContent ?? '';
    vi.setSystemTime(new Date('2026-08-02T11:30:00'));
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(first?.textContent ?? '').toBe(frozen);

    cr.unmount();
  });

  it('drops the gap when the content root is wiped for new content', () => {
    const cr = new ContentRenderer({ mount });
    cr.renderPlaceholder(SCREEN);
    cr.setContentGap(true);
    expect(gapEl(mount)).not.toBeNull();

    // Any state that repaints the root takes the backdrop with it.
    cr.renderPlaceholder(SCREEN);
    expect(gapEl(mount)).toBeNull();

    cr.unmount();
  });

  it('renderPlaceholder accepts a sub-line + detail (mode 23 watchdog disarm)', () => {
    const cr = new ContentRenderer({ mount });
    cr.renderPlaceholder(SCREEN, {
      subline: 'Content unavailable',
      detail: 'This screen is waiting for its content to be updated.',
    });

    const text = mount.textContent ?? '';
    expect(text).toContain('Lobby Display');
    expect(text).toContain('Content unavailable');
    expect(text).toContain('waiting for its content');
    // Never the default idle copy — this is a distinct, known state.
    expect(text).not.toContain('Waiting for content');

    cr.unmount();
  });
});
