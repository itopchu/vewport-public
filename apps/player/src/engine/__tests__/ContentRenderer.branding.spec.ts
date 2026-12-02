import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PlayerPlaybackLock,
  ScreenContentPayload,
} from '@vewport/shared-types';

/**
 * FREE-tier display branding — ContentRenderer `showWatermark` +
 * `showHoldingScreen`.
 *
 * The renderer + CompositionRenderer are mocked (repo convention for player
 * engine specs). These tests assert ContentRenderer's branding surface:
 *
 *   - `showWatermark(true)` mounts ONE holographic mark in the bottom-left of
 *     overlayRoot; idempotent; `showWatermark(false)` removes it. The shimmer
 *     <style> is injected exactly once across instances.
 *   - `showHoldingScreen(lock)` STOPS playback (tears down every live
 *     renderer + the placeholder clock) and mounts a fullscreen branded card
 *     carrying the lock title + message; re-applying refreshes copy in place;
 *     `showHoldingScreen(null)` removes the card. `isPlaybackLocked()` tracks
 *     the mounted state.
 *   - unmount() removes the watermark and holding card.
 */

const { renderLivestreamToDOM, livestreamDispose } = vi.hoisted(() => {
  const livestreamDispose = vi.fn();
  const renderLivestreamToDOM = vi.fn((_url: string, mount: HTMLElement) => {
    const el = document.createElement('div');
    el.dataset['scRole'] = 'livestream';
    mount.appendChild(el);
    return { el, dispose: livestreamDispose };
  });
  return { renderLivestreamToDOM, livestreamDispose };
});

const { CompositionRenderer, compositionApply, compositionDispose } =
  vi.hoisted(() => {
    const compositionApply = vi.fn();
    const compositionDispose = vi.fn();
    class CompositionRenderer {
      apply = compositionApply;
      dispose = compositionDispose;
    }
    return { CompositionRenderer, compositionApply, compositionDispose };
  });

vi.mock('@vewport/renderer', () => ({
  // CompositionRenderer now delegates to the shared renderCompositionToDOM.
  // Inert handle that still appends/removes a composition-root so the runner's
  // layer lifecycle is exercised without real placement rendering.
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
  renderLivestreamToDOM,
}));

vi.mock('@vewport/animation-engine', () => ({
  AnimationCategory: {},
  playAnimation: vi.fn(),
  playDesignAnimations: vi.fn(),
  playEmphasisLoop: vi.fn(() => ({ kill: vi.fn() })),
}));

vi.mock('../CompositionRenderer', () => ({
  CompositionRenderer,
}));

// Imported after the mocks are registered.
import { ContentRenderer } from '../ContentRenderer';

const WATERMARK_ROLE = '[data-sc-role="free-watermark"]';
const LOCK_ROLE = '[data-sc-role="playback-lock"]';
const LOCK_TITLE_ROLE = '[data-sc-role="playback-lock-title"]';
const LOCK_MESSAGE_ROLE = '[data-sc-role="playback-lock-message"]';
const SHIMMER_STYLE_ID = 'sc-holo-watermark-styles';

/**
 * PlaylistRunner commits its CompositionRenderer only after the (mocked,
 * immediately resolving) transition. Flush the microtask queue to reach that
 * post-transition checkpoint.
 */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

function lock(
  overrides: Partial<PlayerPlaybackLock> = {},
): PlayerPlaybackLock {
  return {
    reason: 'free_expired',
    title: 'Your free period has ended',
    message: 'Upgrade your plan to resume playback on this screen.',
    ...overrides,
  };
}

function livestream(url: string | null): ScreenContentPayload {
  return {
    kind: 'livestream',
    url,
    assignedAt: '2026-06-03T00:00:00.000Z',
    reason: url === null ? 'unassigned' : 'assigned',
  };
}

function playlist(): ScreenContentPayload {
  return {
    kind: 'playlist',
    playlistId: 'pl1',
    playlistName: 'PL1',
    assignedAt: '2026-06-03T00:00:00.000Z',
    reason: 'assigned',
    playlist: {
      id: 'pl1',
      name: 'PL1',
      defaults: { durationSeconds: 10, transition: { type: 'none' } } as never,
      items: [
        {
          id: 'i1',
          compositionId: 'c1',
          composition: { id: 'c1' } as never,
          durationSeconds: 10,
          transition: { type: 'none' } as never,
          advance: null,
        },
      ],
    },
  };
}

describe('ContentRenderer — FREE-tier branding', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    renderLivestreamToDOM.mockClear();
    livestreamDispose.mockClear();
    compositionApply.mockClear();
    compositionDispose.mockClear();
    // Wipe any shimmer <style> a previous test injected so the once-per-doc
    // guard can be asserted deterministically.
    document.getElementById(SHIMMER_STYLE_ID)?.remove();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
    document.getElementById(SHIMMER_STYLE_ID)?.remove();
  });

  // ---- Watermark ----------------------------------------------------------

  it('showWatermark(true) mounts one bottom-left mark with the wordmark', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.showWatermark(true);

    const mark = mount.querySelector<HTMLElement>(WATERMARK_ROLE);
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toContain('Vewport');
    // Anchored bottom-left and non-interactive.
    expect(mark?.style.bottom).not.toBe('');
    expect(mark?.style.left).not.toBe('');
    expect(mark?.style.pointerEvents).toBe('none');
    // The inline brand mark SVG is present (no bundler asset import).
    expect(mark?.querySelector('svg')).not.toBeNull();

    cr.unmount();
  });

  it('showWatermark is idempotent — no duplicate marks', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.showWatermark(true);
    cr.showWatermark(true);
    expect(mount.querySelectorAll(WATERMARK_ROLE)).toHaveLength(1);
    cr.unmount();
  });

  it('showWatermark(false) removes the mark', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.showWatermark(true);
    cr.showWatermark(false);
    expect(mount.querySelector(WATERMARK_ROLE)).toBeNull();
    // A redundant off is a safe no-op.
    cr.showWatermark(false);
    expect(mount.querySelector(WATERMARK_ROLE)).toBeNull();
    cr.unmount();
  });

  it('injects the shimmer <style> exactly once across instances', () => {
    const a = new ContentRenderer({ mount, screenId: 'a' });
    a.showWatermark(true);
    const mount2 = document.createElement('div');
    document.body.appendChild(mount2);
    const b = new ContentRenderer({ mount: mount2, screenId: 'b' });
    b.showWatermark(true);

    expect(
      document.querySelectorAll('#' + SHIMMER_STYLE_ID),
    ).toHaveLength(1);
    // The keyframes + reduced-motion guard are present.
    const style = document.getElementById(SHIMMER_STYLE_ID);
    expect(style?.textContent).toContain('@keyframes sc-holo-sheen');
    expect(style?.textContent).toContain('prefers-reduced-motion');

    a.unmount();
    b.unmount();
    mount2.remove();
  });

  it('the watermark survives a content swap (lives in overlayRoot)', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.showWatermark(true);
    cr.setContent(livestream('https://cdn.example/a.m3u8'));
    expect(mount.querySelector(WATERMARK_ROLE)).not.toBeNull();
    cr.unmount();
  });

  // ---- Holding screen -----------------------------------------------------

  it('showHoldingScreen(lock) mounts a branded card with title + message + footer', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    const l = lock();
    cr.showHoldingScreen(l);

    const card = mount.querySelector<HTMLElement>(LOCK_ROLE);
    expect(card).not.toBeNull();
    expect(
      card?.querySelector(LOCK_TITLE_ROLE)?.textContent,
    ).toBe(l.title);
    expect(
      card?.querySelector(LOCK_MESSAGE_ROLE)?.textContent,
    ).toBe(l.message);
    expect(card?.textContent).toContain('vewport.com');
    expect(card?.querySelector('svg')).not.toBeNull();
    expect(cr.isPlaybackLocked()).toBe(true);

    cr.unmount();
  });

  it('STOPS playback — tears down a live playlist runner when locked', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(playlist());
    expect(compositionApply).toHaveBeenCalledTimes(1);
    await flush();

    cr.showHoldingScreen(lock());
    await flush();

    // The runner was disposed and the content root cleared; the card covers
    // the screen from overlayRoot.
    expect(compositionDispose).toHaveBeenCalledTimes(1);
    expect(mount.querySelector('[data-sc-role="playlist-item"]')).toBeNull();
    expect(mount.querySelector(LOCK_ROLE)).not.toBeNull();

    cr.unmount();
  });

  it('STOPS playback — tears down a live livestream when locked', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestream('https://cdn.example/live.m3u8'));
    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(1);

    cr.showHoldingScreen(lock());

    expect(livestreamDispose).toHaveBeenCalledTimes(1);
    expect(mount.querySelector('[data-sc-role="livestream"]')).toBeNull();
    expect(mount.querySelector(LOCK_ROLE)).not.toBeNull();

    cr.unmount();
  });

  it('clears the placeholder clock interval when locked (no leak)', () => {
    vi.useFakeTimers();
    try {
      const screen = { name: 'Lobby' } as never;
      const cr = new ContentRenderer({ mount });
      cr.renderPlaceholder(screen);

      const card = mount
        .querySelector('[data-sc-role="content-root"]')
        ?.firstElementChild;
      const clock = (card?.children[0] as HTMLElement | undefined) ?? null;
      expect(clock).not.toBeNull();

      cr.showHoldingScreen(lock());
      expect(clock?.isConnected).toBe(false);

      // A still-running placeholder interval would repaint; advancing must be
      // inert.
      const frozen = clock?.textContent ?? '';
      vi.advanceTimersByTime(10 * 60 * 1000);
      expect(clock?.textContent ?? '').toBe(frozen);
      expect(mount.querySelector(LOCK_ROLE)).not.toBeNull();

      cr.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-applying a lock refreshes copy in place — no duplicate card', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.showHoldingScreen(lock({ title: 'First', message: 'msg-1' }));
    const first = mount.querySelector(LOCK_ROLE);

    cr.showHoldingScreen(lock({ title: 'Second', message: 'msg-2' }));
    const cards = mount.querySelectorAll(LOCK_ROLE);
    expect(cards).toHaveLength(1);
    // Same node, refreshed copy.
    expect(cards[0]).toBe(first);
    expect(
      cards[0]?.querySelector(LOCK_TITLE_ROLE)?.textContent,
    ).toBe('Second');
    expect(
      cards[0]?.querySelector(LOCK_MESSAGE_ROLE)?.textContent,
    ).toBe('msg-2');

    cr.unmount();
  });

  it('showHoldingScreen(null) removes the card and clears the lock flag', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.showHoldingScreen(lock());
    expect(cr.isPlaybackLocked()).toBe(true);

    cr.showHoldingScreen(null);
    expect(mount.querySelector(LOCK_ROLE)).toBeNull();
    expect(cr.isPlaybackLocked()).toBe(false);
    // Redundant clear is a safe no-op.
    cr.showHoldingScreen(null);
    expect(cr.isPlaybackLocked()).toBe(false);

    cr.unmount();
  });

  it('unlock then replay content resumes playback cleanly', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(playlist());
    await flush();
    cr.showHoldingScreen(lock());
    await flush();
    expect(mount.querySelector(LOCK_ROLE)).not.toBeNull();

    // Engine clears the lock and replays the content from the fresh config.
    cr.showHoldingScreen(null);
    cr.setContent(playlist());
    await flush();

    expect(mount.querySelector(LOCK_ROLE)).toBeNull();
    expect(compositionApply).toHaveBeenCalledTimes(2);
    expect(cr.getCurrentKind()).toBe('playlist');

    cr.unmount();
  });

  it('watermark and holding screen coexist (FREE expired still shows the mark)', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.showWatermark(true);
    cr.showHoldingScreen(lock());
    expect(mount.querySelector(WATERMARK_ROLE)).not.toBeNull();
    expect(mount.querySelector(LOCK_ROLE)).not.toBeNull();
    cr.unmount();
  });

  it('unmount removes the watermark and holding card', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.showWatermark(true);
    cr.showHoldingScreen(lock());
    expect(mount.querySelector(WATERMARK_ROLE)).not.toBeNull();
    expect(mount.querySelector(LOCK_ROLE)).not.toBeNull();

    cr.unmount();
    expect(mount.querySelector(WATERMARK_ROLE)).toBeNull();
    expect(mount.querySelector(LOCK_ROLE)).toBeNull();
  });
});
