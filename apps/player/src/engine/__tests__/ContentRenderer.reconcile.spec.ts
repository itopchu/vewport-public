import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ResolvedPlaylist,
  Screen,
  ScreenContentPayload,
} from '@vewport/shared-types';

/**
 * Sprint-4 item 4.4 — the pre-existing detached-layer black screen.
 *
 * Root cause: ContentRenderer.setContent's playlist arm wiped
 * `contentRoot.innerHTML` BEFORE PlaylistRunner.apply(). On a reconcile
 * (existing runner, currently-playing item still present in the edited
 * playlist) apply() early-returns keeping `currentLayer` — which the wipe
 * had just DETACHED, so a `content:updated` playlist edit that kept the
 * on-screen item blanked the screen until the next advance.
 *
 * Fix under test (two layers):
 *   - ContentRenderer only wipes the content root when a FRESH runner is
 *     about to mount (root fix — the reused runner's layer never leaves the
 *     DOM, so the same instance keeps playing with no re-mount flash);
 *   - PlaylistRunner.apply()'s reconcile branch re-attaches a detached
 *     `currentLayer` (safety net for any future caller that wipes first).
 *
 * Also asserted: the fresh-apply path still wipes foreign DOM (placeholder →
 * playlist), and the removed-current-item reconcile path still swaps layers
 * cleanly. Mock seam mirrors ContentRenderer.sleep.spec.ts.
 */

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
  renderLivestreamToDOM: vi.fn(() => ({
    el: document.createElement('div'),
    dispose: vi.fn(),
  })),
  runTransition: vi.fn(() => Promise.resolve()),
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
import { PlaylistRunner } from '../PlaylistRunner';

const LAYER_SELECTOR = '[data-sc-role="playlist-item"]';

/** Let the runner's awaited (mock-resolved) transition reach its commit. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

function makeItem(id: string, mediaUrl?: string): unknown {
  return {
    id,
    compositionId: 'c-' + id,
    // Empty placements by default: the commit-tail prefetcher walks them and
    // must find nothing to warm (no global fetch stub needed). The optional
    // mediaUrl builds a presigned-media placement for the W5 rotation tests —
    // safe as long as the item is never the prefetch NEIGHBOUR (only the
    // NEXT item's composition is warmed).
    composition: {
      id: 'c-' + id,
      canvasW: 1920,
      canvasH: 1080,
      placements: mediaUrl
        ? [
            {
              id: 'p-' + id,
              content: { kind: 'media', url: mediaUrl, mediaType: 'video' },
            },
          ]
        : [],
    },
    durationSeconds: 10,
    transition: { type: 'none', durationMs: 0 },
    advance: null,
  };
}

function makeResolvedPlaylist(ids: string[]): ResolvedPlaylist {
  return {
    id: 'pl1',
    name: 'PL1',
    defaults: { durationSeconds: 10, transition: { type: 'none' } },
    items: ids.map((id) => makeItem(id)),
  } as unknown as ResolvedPlaylist;
}

/**
 * W5 fixture — same program identity, rotating presign on the CURRENT
 * item's media. The URL lives only on i1 (the mounted item): the one-ahead
 * prefetcher only ever warms the NEXT item (i2, empty), so no fetch stub is
 * needed.
 */
function makeRotatedPlaylist(sig: string): ResolvedPlaylist {
  return {
    id: 'pl1',
    name: 'PL1',
    defaults: { durationSeconds: 10, transition: { type: 'none' } },
    items: [
      makeItem(
        'i1',
        'https://s3.example.com/media/promo.mp4?X-Amz-Signature=' + sig,
      ),
      makeItem('i2'),
    ],
  } as unknown as ResolvedPlaylist;
}

function playlistPayload(ids: string[]): ScreenContentPayload {
  return {
    kind: 'playlist',
    playlistId: 'pl1',
    playlistName: 'PL1',
    assignedAt: '2026-07-15T00:00:00.000Z',
    reason: 'assigned',
    playlist: makeResolvedPlaylist(ids),
  };
}

function rotatedPlaylistPayload(sig: string): ScreenContentPayload {
  return {
    kind: 'playlist',
    playlistId: 'pl1',
    playlistName: 'PL1',
    assignedAt: '2026-07-15T00:00:00.000Z',
    reason: 'assigned',
    playlist: makeRotatedPlaylist(sig),
  };
}

/**
 * Wall sibling of the W5 fixture — same wall identity/geometry, a rotating
 * presign INSIDE the single zone item's composition (so the zone runner's
 * W5 byte-compare fires on a rotation-only re-apply). Single-item zone
 * playlist ⇒ the one-ahead prefetcher never fires (no fetch stub needed).
 */
function rotatedWallPayload(sig: string): ScreenContentPayload {
  return {
    kind: 'videowall',
    videoWall: {
      id: 'wall-1',
      viewport: { x: 0, y: 0, w: 1920, h: 1080 },
      virtualW: 1920,
      virtualH: 1080,
      zones: [
        {
          id: 'z-1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 960, h: 1080 },
          playlist: {
            id: 'zpl-1',
            name: 'Zone loop',
            defaults: { durationSeconds: 10, transition: { type: 'none' } },
            items: [
              {
                id: 'zi-1',
                compositionId: 'zc-1',
                composition: {
                  id: 'zc-1',
                  canvasW: 960,
                  canvasH: 1080,
                  placements: [
                    {
                      id: 'zp-1',
                      content: {
                        kind: 'media',
                        url:
                          'https://s3.example.com/media/wall.mp4?X-Amz-Signature=' +
                          sig,
                        mediaType: 'video',
                      },
                    },
                  ],
                },
                durationSeconds: 10,
                transition: { type: 'none', durationMs: 0 },
                advance: null,
              },
            ],
          },
        },
      ],
    },
    assignedAt: '2026-07-15T00:00:00.000Z',
    reason: 'assigned',
  } as unknown as ScreenContentPayload;
}

describe('ContentRenderer — playlist reconcile keeps the live layer attached', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    compositionApply.mockClear();
    compositionDispose.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
    vi.useRealTimers();
  });

  it('a playlist edit that keeps the on-screen item preserves the SAME attached layer (no wipe, no re-mount)', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(playlistPayload(['i1', 'i2']));
    await flush();

    const layer = mount.querySelector<HTMLElement>(LAYER_SELECTOR);
    expect(layer).not.toBeNull();
    expect(compositionApply).toHaveBeenCalledTimes(1);

    // content:updated playlist edit: i1 stays on screen, its neighbour
    // changes. Before the fix, the pre-apply wipe detached the kept layer —
    // black screen until the next advance.
    cr.setContent(playlistPayload(['i1', 'i3']));
    await flush();

    const layersAfter = mount.querySelectorAll<HTMLElement>(LAYER_SELECTOR);
    expect(layersAfter).toHaveLength(1);
    expect(layersAfter[0]).toBe(layer); // the SAME instance…
    expect(layer!.isConnected).toBe(true); // …still attached — nothing blanked
    // No re-mount flash: the item was never re-rendered or torn down.
    expect(compositionApply).toHaveBeenCalledTimes(1);
    expect(compositionDispose).not.toHaveBeenCalled();

    cr.unmount();
  });

  it('the reconciled item keeps playing and cuts to the edited neighbour on its own schedule', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(playlistPayload(['i1', 'i2']));
    await flush();
    const firstLayer = mount.querySelector<HTMLElement>(LAYER_SELECTOR);

    cr.setContent(playlistPayload(['i1', 'i3']));
    await flush();

    // The in-flight 10s advance timer was untouched by the reconcile: the
    // cut lands on schedule, swapping in a NEW layer for the new neighbour.
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();

    const layers = mount.querySelectorAll<HTMLElement>(LAYER_SELECTOR);
    expect(layers).toHaveLength(1);
    expect(layers[0]).not.toBe(firstLayer);
    expect(firstLayer!.isConnected).toBe(false); // old layer cleanly removed
    expect(compositionApply).toHaveBeenCalledTimes(2);
    expect(compositionDispose).toHaveBeenCalledTimes(1);

    cr.unmount();
  });

  it('fresh apply still wipes foreign DOM: placeholder → playlist', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.renderPlaceholder({ name: 'Lobby', id: 's1' } as unknown as Screen);
    expect(mount.textContent ?? '').toContain('Waiting for content');

    cr.setContent(playlistPayload(['i1', 'i2']));
    await flush();

    expect(mount.textContent ?? '').not.toContain('Waiting for content');
    expect(mount.querySelectorAll(LAYER_SELECTOR)).toHaveLength(1);
    expect(compositionApply).toHaveBeenCalledTimes(1);

    cr.unmount();
  });

  it('an edit that REMOVES the on-screen item still swaps layers cleanly (non-reconcile path unregressed)', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(playlistPayload(['i1', 'i2']));
    await flush();
    const firstLayer = mount.querySelector<HTMLElement>(LAYER_SELECTOR);

    // i1 was deleted — playback resumes from the vacated slot with a
    // crossfade from the (still attached) current layer.
    cr.setContent(playlistPayload(['i2', 'i3']));
    await flush();

    const layers = mount.querySelectorAll<HTMLElement>(LAYER_SELECTOR);
    expect(layers).toHaveLength(1);
    expect(layers[0]).not.toBe(firstLayer);
    expect(firstLayer!.isConnected).toBe(false);
    expect(compositionApply).toHaveBeenCalledTimes(2);
    expect(compositionDispose).toHaveBeenCalledTimes(1);

    cr.unmount();
  });

  it('W5: a URL-rotation refresh reaches the MOUNTED layer — the current item is re-committed in place, and the same bytes re-applied are a pure skip', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(rotatedPlaylistPayload('aaa'));
    await flush();
    expect(compositionApply).toHaveBeenCalledTimes(1);

    // Rotation-only refresh (same program, rotated presign on the VISIBLE
    // item). Before the fix the reconcile kept the live layer verbatim, so
    // the fresh URL reached only FUTURE mounts — a dead visible slot after
    // a long offline stretch (expired presigns + evicted SW cache).
    cr.setContent(rotatedPlaylistPayload('bbb'));
    await flush();

    expect(compositionApply).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(compositionApply.mock.calls[1]![0])).toContain(
      'X-Amz-Signature=bbb',
    );
    expect(mount.querySelectorAll(LAYER_SELECTOR)).toHaveLength(1);
    expect(compositionDispose).toHaveBeenCalledTimes(1);

    // Byte-identical repeat: the zero-re-render skip is untouched.
    cr.setContent(rotatedPlaylistPayload('bbb'));
    await flush();
    expect(compositionApply).toHaveBeenCalledTimes(2);

    cr.unmount();
  });
});

describe('ContentRenderer — wall sibling of W5: a rotation-only wall re-apply re-commits the visible zone item in place', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    compositionApply.mockClear();
    compositionDispose.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
    vi.useRealTimers();
  });

  it('rotated composition bytes in a zone playlist reach the VISIBLE zone layer without a wall rebuild', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(rotatedWallPayload('aaa'));
    await flush();
    expect(compositionApply).toHaveBeenCalledTimes(1);
    const zone = mount.querySelector<HTMLElement>(
      '[data-sc-role="videowall-zone"]',
    );
    expect(zone).not.toBeNull();

    // 4s into the item, the forced URL-rotation refresh lands: same wall,
    // same geometry, rotated presign INSIDE the zone item's composition.
    await vi.advanceTimersByTimeAsync(4_000);
    cr.setContent(rotatedWallPayload('bbb'));
    await flush();

    // Reconcile, not rebuild: the SAME zone element hosts a fresh in-place
    // commit of the same item carrying the rotated URL (the zone runner's
    // W5 path), instead of the fresh URL waiting for the item's own advance.
    const zonesAfter = mount.querySelectorAll('[data-sc-role="videowall-zone"]');
    expect(zonesAfter).toHaveLength(1);
    expect(zonesAfter[0]).toBe(zone);
    expect(compositionApply).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(compositionApply.mock.calls[1]![0])).toContain(
      'X-Amz-Signature=bbb',
    );
    expect(compositionDispose).toHaveBeenCalledTimes(1); // outgoing layer only

    // Byte-identical repeat: the zero-re-render skip is untouched.
    cr.setContent(rotatedWallPayload('bbb'));
    await flush();
    expect(compositionApply).toHaveBeenCalledTimes(2);

    cr.unmount();
  });
});

describe('PlaylistRunner — reconcile re-attaches a detached current layer (safety net)', () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    compositionApply.mockClear();
    compositionDispose.mockClear();
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    host.remove();
    vi.useRealTimers();
  });

  it('re-attaches the SAME layer instance when a caller wiped the mount before a keep-current reconcile', async () => {
    const runner = new PlaylistRunner({ mount: host });
    runner.apply(makeResolvedPlaylist(['i1', 'i2']));
    await flush();

    const layer = host.querySelector<HTMLElement>(LAYER_SELECTOR);
    expect(layer).not.toBeNull();
    expect(runner.getCurrentItemId()).toBe('i1');

    // Simulate the historical caller bug: the mount is wiped out from under
    // the runner while i1 is still the live item.
    host.innerHTML = '';
    expect(layer!.isConnected).toBe(false);

    // Reconcile keeping i1: the branch must re-append the SAME layer — no
    // rebuild (apply-count unchanged → no re-mount flash), screen unblanked.
    runner.apply(makeResolvedPlaylist(['i1', 'i2', 'i3']));
    await flush();

    expect(layer!.isConnected).toBe(true);
    expect(layer!.parentElement).toBe(host);
    expect(runner.getCurrentItemId()).toBe('i1');
    expect(compositionApply).toHaveBeenCalledTimes(1);
    expect(compositionDispose).not.toHaveBeenCalled();

    runner.dispose();
  });

  it('W6a: videos in the re-attached layer are best-effort resumed (detached <video>s are browser-paused)', async () => {
    const runner = new PlaylistRunner({ mount: host });
    runner.apply(makeResolvedPlaylist(['i1', 'i2']));
    await flush();

    const layer = host.querySelector<HTMLElement>(LAYER_SELECTOR)!;
    const video = document.createElement('video');
    const playSpy = vi.fn((): Promise<void> => Promise.resolve());
    video.play = playSpy;
    layer.appendChild(video);

    // A caller wipes the mount (detaching pauses the video), then a
    // keep-current reconcile re-attaches the layer — the net must also
    // nudge playback back to life, not leave a frozen frame.
    host.innerHTML = '';
    runner.apply(makeResolvedPlaylist(['i1', 'i2', 'i3']));
    await flush();

    expect(layer.isConnected).toBe(true);
    expect(playSpy).toHaveBeenCalledTimes(1);

    runner.dispose();
  });
});

describe('PlaylistRunner — rotation-only reconcile re-commits the current item in place (W5)', () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    compositionApply.mockClear();
    compositionDispose.mockClear();
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    host.remove();
    vi.useRealTimers();
  });

  it('re-commits the SAME index with the fresh composition bytes, preserving the elapsed phase', async () => {
    const runner = new PlaylistRunner({ mount: host });
    runner.apply(makeRotatedPlaylist('aaa'));
    await flush();
    expect(runner.getCurrentItemId()).toBe('i1');
    expect(compositionApply).toHaveBeenCalledTimes(1);

    // 4s into the item, the forced URL-rotation refresh lands.
    await vi.advanceTimersByTimeAsync(4_000);
    runner.apply(makeRotatedPlaylist('bbb'));
    await flush();

    // The VISIBLE layer now carries the rotated URL — a fresh in-place
    // commit of the same item, not a wait for its own advance.
    expect(compositionApply).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(compositionApply.mock.calls[1]![0])).toContain(
      'X-Amz-Signature=bbb',
    );
    expect(compositionDispose).toHaveBeenCalledTimes(1);
    expect(runner.getCurrentItemId()).toBe('i1');
    expect(runner.getCurrentIndex()).toBe(0);
    expect(host.querySelectorAll(LAYER_SELECTOR)).toHaveLength(1);
    // Phase continuity: the notional start was back-dated by the elapsed
    // time, so the advance cadence is unchanged by the renewal.
    expect(runner.getItemElapsedMs()).toBe(4_000);

    runner.dispose();
  });

  it('byte-identical current item keeps the zero-re-render skip untouched', async () => {
    const runner = new PlaylistRunner({ mount: host });
    runner.apply(makeRotatedPlaylist('aaa'));
    await flush();
    const layer = host.querySelector<HTMLElement>(LAYER_SELECTOR);

    runner.apply(makeRotatedPlaylist('aaa'));
    await flush();

    expect(compositionApply).toHaveBeenCalledTimes(1);
    expect(compositionDispose).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLElement>(LAYER_SELECTOR)).toBe(layer);

    runner.dispose();
  });
});
