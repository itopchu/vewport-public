import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import {
  TransitionType,
  type ResolvedPlaylist,
  type ResolvedPlaylistItem,
} from '@vewport/shared-types';
import { PlaylistPreview } from '../PlaylistPreview';

// next-intl: echo "<ns>.<key>" — assertions target mount behaviour, not copy.
vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string): string =>
      `${ns}.${key}`,
}));

vi.mock('@/hooks/usePreviewWidgetOptions', () => ({ usePreviewWidgetOptions: () => h.previewOptions }));

vi.mock('@/lib/env', () => ({
  env: { apiBaseUrl: 'http://api.test/v1' },
}));

/**
 * Renderer mock: `renderCompositionToDOM` counts layer mounts;
 * `runTransition` returns a promise WE resolve, so every test can hold the
 * component mid-transition — the exact window in which the production bug
 * (one superseding mount per rAF frame) used to spawn stacked layers.
 */
const h = vi.hoisted(() => {
  const renderCompositionToDOM = vi.fn(() => ({ dispose: vi.fn() }));
  const transitionResolvers: Array<() => void> = [];
  const runTransition = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        transitionResolvers.push(resolve);
      }),
  );
  return { renderCompositionToDOM, runTransition, transitionResolvers, previewOptions: { widgetsApiBaseUrl: 'http://api.test/v1', orgWidgetPlugins: [] } };
});

vi.mock('@vewport/renderer', () => ({
  renderCompositionToDOM: h.renderCompositionToDOM,
  runTransition: h.runTransition,
}));

function makeItem(id: string): ResolvedPlaylistItem {
  return {
    id,
    compositionId: 'comp-' + id,
    composition: {
      id: 'comp-' + id,
      name: 'Comp ' + id,
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      placements: [],
      audioTrack: null,
    },
    durationSeconds: 1,
    transition: { type: TransitionType.FADE, durationMs: 400 },
    advance: null,
  };
}

function makePlaylist(): ResolvedPlaylist {
  return {
    id: 'pl-1',
    name: 'Test playlist',
    defaults: {
      itemDurationSeconds: 10,
      transition: { type: TransitionType.FADE, durationMs: 400 },
    },
    items: [makeItem('a'), makeItem('b'), makeItem('c')],
  };
}

/** Flush the component's async mount() microtasks. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

async function resolveTransitions(): Promise<void> {
  await act(async () => {
    while (h.transitionResolvers.length > 0) {
      h.transitionResolvers.shift()?.();
    }
    await Promise.resolve();
  });
}

function host(): HTMLElement {
  const preview = document.querySelector('[data-testid="playlist-preview"]');
  // The host is the first (absolute inset-0) child of the preview box.
  const el = preview?.firstElementChild;
  if (!(el instanceof HTMLElement)) throw new Error('preview host not found');
  return el;
}

describe('PlaylistPreview — one mount per index change, never per frame', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    h.transitionResolvers.length = 0;
    h.previewOptions = { widgetsApiBaseUrl: 'http://api.test/v1', orgWidgetPlugins: [] };
  });

  it('per-frame currentTime updates within one item never remount it', async () => {
    const playlist = makePlaylist();
    const { rerender } = render(
      <PlaylistPreview playlist={playlist} playing currentTime={0} />,
    );
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(1);

    // ~55 rAF frames inside item 0 (0 ≤ t < 1s) — same playlist identity,
    // exactly what the editor's rAF clock produces while playing.
    for (let frame = 1; frame <= 55; frame += 1) {
      rerender(
        <PlaylistPreview playlist={playlist} playing currentTime={frame * 0.016} />,
      );
    }
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(1);
    // First mount snaps visible without a transition.
    expect(h.runTransition).not.toHaveBeenCalled();
    expect(host().childElementCount).toBe(1);
  });

  it('disposes and remounts when the scoped plugin catalogue changes without a playhead change', async () => {
    const playlist = makePlaylist();
    const { rerender } = render(<PlaylistPreview playlist={playlist} playing currentTime={0} />);
    await flush();
    const first = h.renderCompositionToDOM.mock.results[0]!.value;
    h.previewOptions = { widgetsApiBaseUrl: 'http://api.test/v1', orgWidgetPlugins: [] };
    rerender(<PlaylistPreview playlist={playlist} playing currentTime={0} />);
    await flush();
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);
    expect(host().childElementCount).toBe(1);
  });

  it('crossing an item boundary mounts exactly once, even under per-frame updates mid-transition', async () => {
    const playlist = makePlaylist();
    const { rerender } = render(
      <PlaylistPreview playlist={playlist} playing currentTime={0} />,
    );
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(1);

    // Cross into item 1; the crossfade is now in flight (unresolved).
    rerender(<PlaylistPreview playlist={playlist} playing currentTime={1.05} />);
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);
    expect(h.runTransition).toHaveBeenCalledTimes(1);

    // The bug's window: keep ticking frames while the 400ms transition runs.
    // Before the fix every one of these spawned another superseding mount.
    for (let frame = 1; frame <= 20; frame += 1) {
      rerender(
        <PlaylistPreview
          playlist={playlist}
          playing
          currentTime={1.05 + frame * 0.016}
        />,
      );
    }
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);
    // During the transition: exactly two layers (outgoing + incoming).
    expect(host().childElementCount).toBe(2);

    await resolveTransitions();
    // At rest: the outgoing layer was removed — one layer, no strays.
    expect(host().childElementCount).toBe(1);
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);
  });

  it('a playlist object-identity change mid-transition (refetch) does not re-mount the same index', async () => {
    const playlist = makePlaylist();
    const { rerender } = render(
      <PlaylistPreview playlist={playlist} playing currentTime={0} />,
    );
    await flush();

    rerender(<PlaylistPreview playlist={playlist} playing currentTime={1.05} />);
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);

    // TanStack refetch after an edit: same content, NEW object identity,
    // arriving while the crossfade is still running. The pending-index
    // guard must swallow the re-entrant effect run.
    const refetched = makePlaylist();
    rerender(<PlaylistPreview playlist={refetched} playing currentTime={1.08} />);
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);

    await resolveTransitions();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);

    // And once at rest, another identity change is still a no-op (mounted
    // guard) — no gratuitous remount of the on-screen item.
    rerender(
      <PlaylistPreview playlist={makePlaylist()} playing currentTime={1.2} />,
    );
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);
    expect(host().childElementCount).toBe(1);
  });

  it('rapid scrubbing converges: a late-finishing mount chases the playhead instead of pinning a stale item', async () => {
    const playlist = makePlaylist();
    const { rerender } = render(
      <PlaylistPreview playlist={playlist} playing={false} currentTime={0} />,
    );
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(1);

    // Scrub to item 1 (transition in flight), then straight back to item 0
    // BEFORE it finishes. Item 0 still reads as "mounted", so no new mount
    // may start — but the in-flight one must not win the screen either.
    rerender(<PlaylistPreview playlist={playlist} playing={false} currentTime={1.5} />);
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);
    rerender(<PlaylistPreview playlist={playlist} playing={false} currentTime={0.2} />);
    await flush();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(2);

    // Item-1 mount finishes late → it must chase the playhead back to 0.
    await resolveTransitions();
    expect(h.renderCompositionToDOM).toHaveBeenCalledTimes(3);
    await resolveTransitions(); // the chase's own crossfade
    expect(host().childElementCount).toBe(1);
  });
});
