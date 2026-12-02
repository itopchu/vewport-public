import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type {
  PlaylistItemAdvance,
  ResolvedPlaylist,
} from '@vewport/shared-types';

/**
 * PLAYLIST ADVANCE CONDITIONS — the runner's per-item advance state machine.
 *
 * Only font readiness + transitions are stubbed in `@vewport/renderer`; the
 * rest (renderCompositionToDOM, MediaPlacementRenderer, renderEmbedToDOM, the
 * design/livestream element renderers) is REAL so these tests exercise the
 * runner + the REAL CompositionRenderer/MediaPlacementRenderer media path: a
 * media (VIDEO) placement builds a real jsdom `<video>`, and we dispatch a
 * synthetic `ended` event on it to drive the onEnd / replays /
 * maxTimeOrReplays logic. Image / embed items (no `ended`) prove the
 * safety-net timer still advances. Pixels are not asserted — only WHICH item
 * is on screen after each event.
 */

// This suite drives the REAL composition/media render path: a media (VIDEO)
// placement must build a real jsdom `<video>` so we can dispatch a synthetic
// `ended` and exercise the onEnd / replays / maxTimeOrReplays advance logic.
// So renderCompositionToDOM + MediaPlacementRenderer + renderEmbedToDOM stay
// real — only font readiness (no real fonts in jsdom) and transitions (we
// don't want to await real GSAP timelines) are stubbed.
vi.mock('@vewport/renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vewport/renderer')>();
  return {
    ...actual,
    ensureFontsReady: vi.fn(() => Promise.resolve()),
    runTransition: vi.fn(() => Promise.resolve()),
  };
});

// Imported after the mock is registered.
import { PlaylistRunner } from '../PlaylistRunner';

type ContentKind = 'video' | 'image' | 'embed';

/**
 * Build a resolved item whose single placement is the chosen content kind.
 * - `video` → a media placement with mediaType VIDEO ⇒ a real `<video>` that
 *   can fire `ended`.
 * - `image` → a media placement with mediaType IMAGE ⇒ an `<img>` (no `ended`).
 * - `embed` → an embed placement (no `ended`).
 */
function makeItem(
  id: string,
  kind: ContentKind,
  durationSeconds: number | null,
  advance: PlaylistItemAdvance | null,
) {
  let content: Record<string, unknown>;
  if (kind === 'video') {
    content = {
      kind: 'media',
      mediaAssetId: 'm-' + id,
      url: 'https://example.test/' + id + '.mp4',
      mediaType: 'video',
      mimeType: 'video/mp4',
    };
  } else if (kind === 'image') {
    content = {
      kind: 'media',
      mediaAssetId: 'm-' + id,
      url: 'https://example.test/' + id + '.png',
      mediaType: 'image',
      mimeType: 'image/png',
    };
  } else {
    content = { kind: 'embed', mediaAssetId: null, url: 'https://e.test/' + id, provider: 'generic' };
  }
  return {
    id,
    compositionId: 'c-' + id,
    composition: {
      id: 'c-' + id,
      name: 'comp-' + id,
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        {
          id: 'p-' + id,
          transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
          fitMode: 'contain',
          content,
        },
      ],
    },
    durationSeconds,
    transition: { type: 'none', durationMs: 0 },
    advance,
  };
}

function makePlaylist(
  specs: Array<{
    id: string;
    kind?: ContentKind;
    durationSeconds?: number | null;
    advance?: PlaylistItemAdvance | null;
  }>,
): ResolvedPlaylist {
  return {
    id: 'pl',
    name: 'PL',
    defaults: { itemDurationSeconds: 10, transition: { type: 'none', durationMs: 0 } },
    items: specs.map((s) =>
      makeItem(
        s.id,
        s.kind ?? 'video',
        s.durationSeconds === undefined ? 10 : s.durationSeconds,
        s.advance ?? null,
      ),
    ),
  } as unknown as ResolvedPlaylist;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

/** Dispatch a synthetic `ended` on the currently-mounted `<video>`. */
function fireVideoEnded(mount: HTMLElement): boolean {
  const videos = mount.querySelectorAll('video');
  // The most-recently mounted layer is last in the DOM.
  const video = videos[videos.length - 1];
  if (!video) return false;
  video.dispatchEvent(new Event('ended'));
  return true;
}

describe('PlaylistRunner advance conditions', () => {
  let mount: HTMLElement;
  let runner: PlaylistRunner;

  beforeEach(() => {
    vi.useFakeTimers();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    runner = new PlaylistRunner({ mount });
    // jsdom <video>.play() is unimplemented and throws — stub it so the
    // renderer's best-effort play()/replay() resolves silently.
    vi
      .spyOn(window.HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => Promise.resolve());
    vi
      .spyOn(window.HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => undefined);
    vi
      .spyOn(window.HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    runner.dispose();
    mount.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('LEGACY (advance:null) advances on the duration timer', async () => {
    runner.apply(makePlaylist([{ id: 'A', advance: null }, { id: 'B', advance: null }]));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it("duration mode behaves like legacy (advances on the timer, not on 'ended')", async () => {
    runner.apply(
      makePlaylist([
        { id: 'A', advance: { mode: 'duration', durationSeconds: 10 } },
        { id: 'B' },
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // A 'duration' video still loops, so no 'ended' fires — even if one did,
    // it must be ignored. Force one for safety; A must stay.
    fireVideoEnded(mount);
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it("onEnd advances on the video 'ended' before the safety net", async () => {
    runner.apply(
      makePlaylist([
        { id: 'A', kind: 'video', durationSeconds: 600, advance: { mode: 'onEnd', durationSeconds: 600 } },
        { id: 'B' },
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // The video ends at 4s — well before the 600s safety net.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(fireVideoEnded(mount)).toBe(true);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('onEnd falls back to the safety-net timer for a non-endable item (image)', async () => {
    runner.apply(
      makePlaylist([
        { id: 'A', kind: 'image', durationSeconds: 8, advance: { mode: 'onEnd', durationSeconds: 8 } },
        { id: 'B' },
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // An image never fires 'ended'; the safety net at 8s must advance.
    await vi.advanceTimersByTimeAsync(8_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('onEnd falls back to the safety-net timer for an embed (no ended)', async () => {
    runner.apply(
      makePlaylist([
        { id: 'A', kind: 'embed', durationSeconds: 6, advance: { mode: 'onEnd', durationSeconds: 6 } },
        { id: 'B' },
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    await vi.advanceTimersByTimeAsync(6_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('replays:3 advances only after the 3rd ended', async () => {
    runner.apply(
      makePlaylist([
        { id: 'A', kind: 'video', durationSeconds: 600, advance: { mode: 'replays', replays: 3 } },
        { id: 'B' },
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');

    fireVideoEnded(mount); // 1
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    fireVideoEnded(mount); // 2
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    fireVideoEnded(mount); // 3 → advance
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('maxTimeOrReplays advances on the time cap when it comes first', async () => {
    runner.apply(
      makePlaylist([
        {
          id: 'A',
          kind: 'video',
          durationSeconds: 30,
          advance: { mode: 'maxTimeOrReplays', maxSeconds: 30, replays: 100 },
        },
        { id: 'B' },
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // Two ends arrive (far short of 100), then the 30s cap fires first.
    fireVideoEnded(mount);
    await flush();
    fireVideoEnded(mount);
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('maxTimeOrReplays advances on the replay count when it comes first', async () => {
    runner.apply(
      makePlaylist([
        {
          id: 'A',
          kind: 'video',
          durationSeconds: 600,
          advance: { mode: 'maxTimeOrReplays', maxSeconds: 600, replays: 2 },
        },
        { id: 'B' },
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    fireVideoEnded(mount); // 1
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    fireVideoEnded(mount); // 2 → advance (before the 600s cap)
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('ignores a STALE ended from a torn-down item (generation guard)', async () => {
    runner.apply(
      makePlaylist([
        { id: 'A', kind: 'video', durationSeconds: 600, advance: { mode: 'onEnd', durationSeconds: 600 } },
        { id: 'B', kind: 'video', durationSeconds: 600, advance: { mode: 'onEnd', durationSeconds: 600 } },
        { id: 'C' },
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');

    // Grab A's video element BEFORE it advances away.
    const aVideo = mount.querySelector('video');
    expect(aVideo).not.toBeNull();

    // A ends → advance to B.
    fireVideoEnded(mount);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');

    // A stale 'ended' from A's (now torn-down) element must NOT advance B.
    aVideo?.dispatchEvent(new Event('ended'));
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });
});
