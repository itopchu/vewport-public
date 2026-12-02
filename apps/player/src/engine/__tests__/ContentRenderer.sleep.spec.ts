import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenContentPayload } from '@vewport/shared-types';

/**
 * Schedule-driven screen SLEEP — ContentRenderer `kind:'sleep'` branch.
 *
 * The renderer + CompositionRenderer are mocked (repo convention for player
 * engine specs). These tests assert ContentRenderer's *routing* for sleep:
 *
 *   - a `kind:'sleep'` payload tears down EVERY live renderer (design,
 *     playlist, livestream, video wall) and paints the content root solid
 *     black — no clock, no timers, no leftover content.
 *   - the content transition fires with `{ kind:'sleep' }` then resets the
 *     analytics snapshot to null.
 *   - `getCurrentKind()` reports `'sleep'` so the SnapshotCapturer can
 *     branch on it.
 *   - WAKE: the next `content:updated` (playlist / livestream / design)
 *     rebuilds that content cleanly through the existing arms with no
 *     special wake logic and no leaked timers/listeners.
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
    // Minimal stand-in: PlaylistRunner builds a `playlist-item` layer in the
    // mount and constructs one renderer per item. We only need apply/dispose
    // spies to observe rebuild + teardown without the real render stack.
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

const SLEEP_ROLE = '[data-sc-role="sleep-black"]';

/**
 * PlaylistRunner builds its CompositionRenderer synchronously but only
 * commits it to `currentRenderer` after the (awaited) transition resolves.
 * `runTransition` is mocked to resolve immediately, so flushing the
 * microtask queue lets the runner reach its post-transition checkpoint.
 */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

function sleep(
  reason: 'assigned' | 'unassigned' = 'assigned',
): ScreenContentPayload {
  return {
    kind: 'sleep',
    assignedAt: '2026-05-31T00:00:00.000Z',
    reason,
  };
}

function livestream(url: string | null): ScreenContentPayload {
  return {
    kind: 'livestream',
    url,
    assignedAt: '2026-05-31T00:00:00.000Z',
    reason: url === null ? 'unassigned' : 'assigned',
  };
}

function playlist(): ScreenContentPayload {
  return {
    kind: 'playlist',
    playlistId: 'pl1',
    playlistName: 'PL1',
    assignedAt: '2026-05-31T00:00:00.000Z',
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

describe('ContentRenderer — sleep branch', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    renderLivestreamToDOM.mockClear();
    livestreamDispose.mockClear();
    compositionApply.mockClear();
    compositionDispose.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('paints the content root solid black with no clock and emits a sleep transition', () => {
    const onContentChanged = vi.fn();
    const cr = new ContentRenderer({ mount, screenId: 's1', onContentChanged });

    cr.setContent(sleep());

    const fill = mount.querySelector<HTMLElement>(SLEEP_ROLE);
    expect(fill).not.toBeNull();
    expect(fill?.style.background).toBe('rgb(0, 0, 0)');

    // No placeholder clock / "Waiting for content" copy must survive.
    expect(mount.textContent ?? '').not.toContain('Waiting for content');

    expect(onContentChanged).toHaveBeenCalledTimes(1);
    expect(onContentChanged.mock.calls[0]?.[1]).toEqual({ kind: 'sleep' });

    cr.unmount();
  });

  it('getCurrentKind() reports sleep so the capturer can branch on it', () => {
    const cr = new ContentRenderer({ mount });
    cr.setContent(sleep());
    expect(cr.getCurrentKind()).toBe('sleep');
    expect(cr.getLastContent()?.kind).toBe('sleep');
    cr.unmount();
  });

  it('tears down a live livestream when sleep arrives', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestream('https://cdn.example/live/master.m3u8'));
    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(1);

    cr.setContent(sleep());

    expect(livestreamDispose).toHaveBeenCalledTimes(1);
    expect(mount.querySelector('[data-sc-role="livestream"]')).toBeNull();
    expect(mount.querySelector(SLEEP_ROLE)).not.toBeNull();

    cr.unmount();
  });

  it('tears down a live playlist runner when sleep arrives', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(playlist());
    expect(compositionApply).toHaveBeenCalledTimes(1);
    await flush(); // let the runner commit its first item.

    cr.setContent(sleep());
    await flush(); // let the disposed runner tear its renderer down.

    // The runner was disposed (its composition renderer torn down) and the
    // content root now holds only the black fill.
    expect(compositionDispose).toHaveBeenCalledTimes(1);
    expect(mount.querySelector(SLEEP_ROLE)).not.toBeNull();

    cr.unmount();
  });

  it('clears the placeholder clock interval when sleep replaces the placeholder (no leak)', () => {
    vi.useFakeTimers();
    try {
      const screen = { name: 'Lobby' } as never;
      const cr = new ContentRenderer({ mount });
      cr.renderPlaceholder(screen);

      // Placeholder clock node exists before sleep.
      const card = mount
        .querySelector('[data-sc-role="content-root"]')
        ?.firstElementChild;
      const clock = (card?.children[0] as HTMLElement | undefined) ?? null;
      expect(clock).not.toBeNull();

      cr.setContent(sleep());
      expect(clock?.isConnected).toBe(false);

      // A still-running placeholder interval would throw / repaint; advancing
      // a long way must be inert.
      const frozen = clock?.textContent ?? '';
      vi.advanceTimersByTime(10 * 60 * 1000);
      expect(clock?.textContent ?? '').toBe(frozen);
      expect(mount.querySelector(SLEEP_ROLE)).not.toBeNull();

      cr.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('WAKE: rebuilds a livestream cleanly after sleep (no special wake path)', () => {
    const onContentChanged = vi.fn();
    const cr = new ContentRenderer({ mount, screenId: 's1', onContentChanged });

    cr.setContent(livestream('https://cdn.example/a.m3u8'));
    cr.setContent(sleep());
    expect(livestreamDispose).toHaveBeenCalledTimes(1);

    // Schedule window ends → server re-emits the underlying content.
    cr.setContent(livestream('https://cdn.example/b.m3u8'));

    // Rebuilt from scratch through the normal livestream arm.
    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(2);
    expect(renderLivestreamToDOM.mock.calls[1]?.[0]).toBe(
      'https://cdn.example/b.m3u8',
    );
    expect(mount.querySelector(SLEEP_ROLE)).toBeNull();
    expect(mount.querySelector('[data-sc-role="livestream"]')).not.toBeNull();
    expect(cr.getCurrentKind()).toBe('livestream');

    cr.unmount();
  });

  it('WAKE: rebuilds a playlist runner cleanly after sleep', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });

    cr.setContent(playlist());
    expect(compositionApply).toHaveBeenCalledTimes(1);
    await flush();

    cr.setContent(sleep());
    await flush();
    expect(compositionDispose).toHaveBeenCalledTimes(1);

    // Wake: the playlist re-arrives and a fresh runner is built from scratch.
    cr.setContent(playlist());
    await flush();
    expect(compositionApply).toHaveBeenCalledTimes(2);
    expect(mount.querySelector(SLEEP_ROLE)).toBeNull();
    expect(cr.getCurrentKind()).toBe('playlist');

    cr.unmount();
  });

  it('disposes the black fill on unmount (idempotent teardown)', () => {
    const cr = new ContentRenderer({ mount });
    cr.setContent(sleep());
    expect(mount.querySelector(SLEEP_ROLE)).not.toBeNull();
    cr.unmount();
    // unmount removes the whole content root from the mount.
    expect(mount.querySelector(SLEEP_ROLE)).toBeNull();
  });
});
