import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaType } from '@vewport/shared-types';
import type { ResolvedComposition } from '@vewport/shared-types';

/**
 * renderCompositionToDOM — the "page" renderer shared by the player (live
 * screens) and the dashboard preview. This is the package-side port of the
 * behaviour the player's CompositionRenderer.spec.ts used to cover before the
 * implementation moved here; only the LEAF element renderers
 * (design / embed / livestream / stream) are mocked so we assert the
 * composition's own geometry / paint-order / failure-isolation / teardown /
 * audio logic against the real {@link renderCompositionToDOM}.
 *
 * The `media` placement is deliberately NOT mocked: it goes through the real
 * {@link MediaPlacementRenderer}, so a media/image placement builds a real
 * `<img>` and an embed placement a real iframe — the regression this whole
 * extraction fixes (a media / embed placement was a black "missing" frame).
 */

const designDispose = vi.fn();
const livestreamDispose = vi.fn();
const embedDispose = vi.fn();
const streamDispose = vi.fn();

const renderDesignToDOM = vi.fn((_design: unknown, container: HTMLElement) => {
  const stage = document.createElement('div');
  stage.dataset['scRole'] = 'design-stage';
  container.appendChild(stage);
  return {
    stage,
    dispose: designDispose,
    update: vi.fn(),
    getElementById: vi.fn(() => null),
  };
});
const renderLivestreamToDOM = vi.fn((_url: string, mount: HTMLElement) => {
  const el = document.createElement('div');
  el.dataset['scRole'] = 'livestream';
  mount.appendChild(el);
  return { el, dispose: livestreamDispose };
});
const renderStreamToDOM = vi.fn((_input: unknown, mount: HTMLElement) => {
  const el = document.createElement('div');
  el.dataset['scRole'] = 'stream';
  mount.appendChild(el);
  return { el, dispose: streamDispose };
});

// embed is mocked at the leaf so we assert the composition routes the URL +
// disposes the handle; the real iframe behaviour is covered by
// render-embed.spec.ts. The NEW bug-fix case below still proves the embed
// mounts a CONCRETE child (a real <div> here, an <iframe> in production)
// rather than a missing frame.
const renderEmbedToDOM = vi.fn((_url: string, mount: HTMLElement) => {
  const el = document.createElement('div');
  el.dataset['scRole'] = 'embed';
  mount.appendChild(el);
  return { el, dispose: embedDispose };
});

vi.mock('../../render', () => ({
  renderDesignToDOM: (...args: [unknown, HTMLElement]) =>
    renderDesignToDOM(...args),
}));
vi.mock('../../elements/embed', () => ({
  renderEmbedToDOM: (url: string, mount: HTMLElement) =>
    renderEmbedToDOM(url, mount),
}));
vi.mock('../../elements/livestream', () => ({
  renderLivestreamToDOM: (url: string, mount: HTMLElement) =>
    renderLivestreamToDOM(url, mount),
}));
vi.mock('../../elements/stream', () => ({
  renderStreamToDOM: (input: unknown, mount: HTMLElement) =>
    renderStreamToDOM(input, mount),
}));

import { renderCompositionToDOM } from '../render-composition';
import type { CompositionRenderHandle } from '../types';

const SCREEN = { width: 1920, height: 1080 };

function placement(
  id: string,
  rect: { x: number; y: number; w: number; h: number; zIndex: number; rotation?: number },
  content: ResolvedComposition['placements'][number]['content'],
  fitMode: 'cover' | 'contain' | 'stretch' | 'tile' = 'contain',
  opacity?: number,
): ResolvedComposition['placements'][number] {
  return { id, transform: rect, fitMode, opacity, content };
}

describe('renderCompositionToDOM', () => {
  let mount: HTMLElement;
  let handle: CompositionRenderHandle | null;

  beforeEach(() => {
    // jsdom does not implement HTMLMediaElement.play/pause/load — stub them so
    // the real MediaPlacementRenderer (<video>) + composition <audio> don't
    // throw when this renderer mounts them.
    const proto = HTMLMediaElement.prototype as unknown as {
      play: () => Promise<void>;
      pause: () => void;
      load: () => void;
    };
    proto.play = vi.fn().mockResolvedValue(undefined);
    proto.pause = vi.fn();
    proto.load = vi.fn();

    mount = document.createElement('div');
    document.body.appendChild(mount);
    handle = null;
    renderDesignToDOM.mockClear();
    renderLivestreamToDOM.mockClear();
    renderEmbedToDOM.mockClear();
    renderStreamToDOM.mockClear();
    designDispose.mockClear();
    livestreamDispose.mockClear();
    embedDispose.mockClear();
    streamDispose.mockClear();
  });

  afterEach(() => {
    handle?.dispose();
    mount.remove();
    vi.clearAllMocks();
  });

  it('positions a design and a media side-by-side at the composition→screen scale', () => {
    // Composition canvas 960×540 → screen 1920×1080 ⇒ scaleX=scaleY=2.
    const composition: ResolvedComposition = {
      id: 'c1',
      name: 'Two up',
      canvasW: 960,
      canvasH: 540,
      backgroundColor: '#101010',
      audioTrack: null,
      placements: [
        placement(
          'left',
          { x: 0, y: 0, w: 480, h: 540, zIndex: 0 },
          { kind: 'design', designId: 'd1', design: { id: 'd1' } as never },
        ),
        placement(
          'right',
          { x: 480, y: 0, w: 480, h: 540, zIndex: 1 },
          {
            kind: 'media',
            mediaAssetId: 'm1',
            url: 'http://img/x.png',
            mediaType: MediaType.IMAGE,
            mimeType: 'image/png',
          },
          'cover',
        ),
      ],
    };

    handle = renderCompositionToDOM(composition, mount, SCREEN, {});

    expect(handle.getPlacementCount()).toBe(2);
    const root = mount.querySelector(
      '[data-sc-role="composition-root"]',
    ) as HTMLElement;
    expect(root).not.toBeNull();
    expect(root.style.backgroundColor).toBe('rgb(16, 16, 16)');

    const cells = root.querySelectorAll<HTMLElement>(
      '[data-sc-role="composition-placement"]',
    );
    expect(cells).toHaveLength(2);

    const [left, right] = Array.from(cells);
    // Left: design at (0,0,480,540) × scale 2.
    expect(left!.style.left).toBe('0px');
    expect(left!.style.width).toBe('960px');
    expect(left!.style.height).toBe('1080px');
    // Right: media at (480,0,480,540) × scale 2.
    expect(right!.style.left).toBe('960px');
    expect(right!.style.width).toBe('960px');
    expect(right!.style.zIndex).toBe('1');

    // Design placement went through the renderer; media built an <img>.
    expect(renderDesignToDOM).toHaveBeenCalledTimes(1);
    const img = right!.querySelector('img');
    expect(img).not.toBeNull();
    expect(img!.style.objectFit).toBe('cover');
  });

  it('paints placements in ascending zIndex order regardless of array order', () => {
    const composition: ResolvedComposition = {
      id: 'c2',
      name: 'Stack',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'top',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 5 },
          { kind: 'livestream', url: 'http://s/live.m3u8' },
        ),
        placement(
          'bottom',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 1 },
          { kind: 'design', designId: 'd', design: { id: 'd' } as never },
        ),
      ],
    };
    handle = renderCompositionToDOM(composition, mount, SCREEN, {});
    const cells = mount.querySelectorAll<HTMLElement>(
      '[data-sc-role="composition-placement"]',
    );
    // DOM order follows ascending zIndex: bottom (1) before top (5).
    expect(cells[0]!.dataset['scPlacementId']).toBe('bottom');
    expect(cells[1]!.dataset['scPlacementId']).toBe('top');
  });

  it('renders a missing-content frame for a null design and does NOT throw or tear down siblings', () => {
    const composition: ResolvedComposition = {
      id: 'c3',
      name: 'Broken + good',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'broken',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 0 },
          { kind: 'design', designId: 'gone', design: null },
        ),
        placement(
          'good',
          { x: 100, y: 0, w: 100, h: 100, zIndex: 1 },
          { kind: 'design', designId: 'd', design: { id: 'd' } as never },
        ),
      ],
    };

    expect(() => {
      handle = renderCompositionToDOM(composition, mount, SCREEN, {});
    }).not.toThrow();
    expect(handle!.getPlacementCount()).toBe(2);
    // The broken placement shows a missing frame; the good one rendered.
    const missing = mount.querySelectorAll('[data-sc-role="placement-missing"]');
    expect(missing).toHaveLength(1);
    expect(renderDesignToDOM).toHaveBeenCalledTimes(1); // only the good one
  });

  // ---- NEW: the bug this extraction fixes --------------------------------

  it('renders a CONCRETE element (not a black/missing frame) for a media image and an embed', () => {
    const composition: ResolvedComposition = {
      id: 'cFix',
      name: 'Image + embed',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'pic',
          { x: 0, y: 0, w: 960, h: 1080, zIndex: 0 },
          {
            kind: 'media',
            mediaAssetId: 'm1',
            url: 'http://img/photo.jpg',
            mediaType: MediaType.IMAGE,
            mimeType: 'image/jpeg',
          },
          'cover',
        ),
        placement(
          'yt',
          { x: 960, y: 0, w: 960, h: 1080, zIndex: 1 },
          {
            kind: 'embed',
            mediaAssetId: null,
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            provider: 'youtube',
          },
        ),
      ],
    };

    handle = renderCompositionToDOM(composition, mount, SCREEN, {});

    const cells = mount.querySelectorAll<HTMLElement>(
      '[data-sc-role="composition-placement"]',
    );
    expect(cells).toHaveLength(2);
    const [picCell, embedCell] = Array.from(cells);

    // The image placement built a real <img> with the resolved src — NOT a
    // missing/black frame.
    const img = picCell!.querySelector('img');
    expect(img).not.toBeNull();
    expect(img!.getAttribute('src')).toBe('http://img/photo.jpg');
    expect(picCell!.querySelector('[data-sc-role="placement-missing"]')).toBeNull();

    // The embed placement routed its URL into the embed renderer and mounted a
    // concrete embed child.
    expect(renderEmbedToDOM).toHaveBeenCalledTimes(1);
    expect(renderEmbedToDOM).toHaveBeenCalledWith(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      embedCell,
    );
    expect(embedCell!.querySelector('[data-sc-role="embed"]')).not.toBeNull();
    expect(
      embedCell!.querySelector('[data-sc-role="placement-missing"]'),
    ).toBeNull();
  });

  it('sets the <video> poster from a media placement posterUrl and leaves it unset when absent', () => {
    const composition: ResolvedComposition = {
      id: 'cPoster',
      name: 'Video posters',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'with-poster',
          { x: 0, y: 0, w: 960, h: 1080, zIndex: 0 },
          {
            kind: 'media',
            mediaAssetId: 'v1',
            url: 'http://vid/clip.mp4',
            mediaType: MediaType.VIDEO,
            mimeType: 'video/mp4',
            posterUrl: 'http://vid/thumb.jpg',
          },
          'cover',
        ),
        placement(
          'no-poster',
          { x: 960, y: 0, w: 960, h: 1080, zIndex: 1 },
          {
            kind: 'media',
            mediaAssetId: 'v2',
            url: 'http://vid/other.mp4',
            mediaType: MediaType.VIDEO,
            mimeType: 'video/mp4',
          },
          'cover',
        ),
      ],
    };

    handle = renderCompositionToDOM(composition, mount, SCREEN, {});

    const cells = mount.querySelectorAll<HTMLElement>(
      '[data-sc-role="composition-placement"]',
    );
    expect(cells).toHaveLength(2);
    const [withPoster, noPoster] = Array.from(cells);

    // The thumbnail-backed placement shows its poster until first decode.
    const posterVideo = withPoster!.querySelector('video');
    expect(posterVideo).not.toBeNull();
    expect(posterVideo!.getAttribute('poster')).toBe('http://vid/thumb.jpg');

    // No posterUrl ⇒ the attribute is never set (today's behaviour).
    const plainVideo = noPoster!.querySelector('video');
    expect(plainVideo).not.toBeNull();
    expect(plainVideo!.getAttribute('poster')).toBeNull();
  });

  // ---- Stream + audio + teardown ----------------------------------------

  it('mounts an HLS stream placement via renderStreamToDOM with resolved auth and disposes it', () => {
    const composition: ResolvedComposition = {
      id: 'cS',
      name: 'Stream',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'live',
          { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
          {
            kind: 'stream',
            mediaAssetId: 'm-stream',
            url: 'https://cdn.example.com/live/s.m3u8',
            protocol: 'hls' as never,
            auth: {
              mode: 'headers',
              headers: { Authorization: 'Bearer tok' },
              withCredentials: false,
            },
          },
        ),
      ],
    };

    handle = renderCompositionToDOM(composition, mount, SCREEN, {});
    expect(handle.getPlacementCount()).toBe(1);
    expect(renderStreamToDOM).toHaveBeenCalledTimes(1);
    expect(renderStreamToDOM).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://cdn.example.com/live/s.m3u8',
        protocol: 'hls',
        auth: {
          mode: 'headers',
          headers: { Authorization: 'Bearer tok' },
          withCredentials: false,
        },
      }),
      expect.any(HTMLElement),
    );

    handle.dispose();
    handle = null;
    expect(streamDispose).toHaveBeenCalled();
  });

  it('renders a missing frame (no stream mount) for a stream placement with a null url', () => {
    const composition: ResolvedComposition = {
      id: 'cS0',
      name: 'Stream gone',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'live',
          { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
          {
            kind: 'stream',
            mediaAssetId: 'm-gone',
            url: null,
            protocol: 'hls' as never,
            auth: { mode: 'none' },
          },
        ),
      ],
    };

    handle = renderCompositionToDOM(composition, mount, SCREEN, {});
    expect(renderStreamToDOM).not.toHaveBeenCalled();
    const missing = mount.querySelector('[data-sc-role="placement-missing"]');
    expect(missing).not.toBeNull();
    expect(missing!.textContent).toBe('Stream unavailable');
  });

  it('mounts a hidden looped <audio> for a resolved audioTrack and disposes it on teardown', () => {
    const composition: ResolvedComposition = {
      id: 'cA',
      name: 'With music',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: {
        mediaAssetId: 'a1',
        url: 'http://audio/track.mp3',
        volume: 0.6,
        loop: true,
      },
      placements: [
        placement(
          'd',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 0 },
          { kind: 'design', designId: 'd', design: { id: 'd' } as never },
        ),
      ],
    };
    handle = renderCompositionToDOM(composition, mount, SCREEN, { mountAudio: true });

    const audio = mount.querySelector<HTMLAudioElement>(
      '[data-sc-role="composition-audio"]',
    );
    expect(audio).not.toBeNull();
    expect(audio?.src).toBe('http://audio/track.mp3');
    expect(audio?.loop).toBe(true);
    expect(audio?.volume).toBeCloseTo(0.6);
    // Background bed is audible by design.
    expect(audio?.muted).toBe(false);
    expect(audio?.style.display).toBe('none');

    handle.dispose();
    handle = null;
    // dispose() tears down the audio element with the rest of the composition.
    expect(mount.querySelector('[data-sc-role="composition-audio"]')).toBeNull();
  });

  it('mounts no <audio> when mountAudio is false (dashboard preview)', () => {
    const composition: ResolvedComposition = {
      id: 'cPreview',
      name: 'Silent preview',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: {
        mediaAssetId: 'a1',
        url: 'http://audio/track.mp3',
        volume: 1,
        loop: true,
      },
      placements: [],
    };
    handle = renderCompositionToDOM(composition, mount, SCREEN, {
      mountAudio: false,
    });
    expect(mount.querySelector('[data-sc-role="composition-audio"]')).toBeNull();
  });

  it('applies rotation and opacity from the placement transform', () => {
    const composition: ResolvedComposition = {
      id: 'c4',
      name: 'Rotated',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'r',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 0, rotation: 45 },
          { kind: 'design', designId: 'd', design: { id: 'd' } as never },
          'contain',
          0.5,
        ),
      ],
    };
    handle = renderCompositionToDOM(composition, mount, SCREEN, {});
    const cell = mount.querySelector<HTMLElement>(
      '[data-sc-role="composition-placement"]',
    );
    expect(cell!.style.transform).toBe('rotate(45deg)');
    expect(cell!.style.opacity).toBe('0.5');
  });

  it('forwards per-design render options (auth headers) into renderDesignToDOM', () => {
    const composition: ResolvedComposition = {
      id: 'cOpts',
      name: 'Design with widgets',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'd',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 0 },
          { kind: 'design', designId: 'd', design: { id: 'd' } as never },
        ),
      ],
    };
    const getAuthHeaders = (): Record<string, string> => ({
      Authorization: 'Bearer screen-token',
    });
    handle = renderCompositionToDOM(composition, mount, SCREEN, {
      getDesignRenderOptions: () => ({
        getAuthHeaders,
        widgetsApiBaseUrl: 'http://api/v1',
      }),
    });

    expect(renderDesignToDOM).toHaveBeenCalledTimes(1);
    const opts = renderDesignToDOM.mock.calls[0]![2] as {
      getAuthHeaders: () => Record<string, string>;
      widgetsApiBaseUrl: string;
      fitMode: string;
    };
    expect(opts.fitMode).toBe('contain');
    expect(opts.widgetsApiBaseUrl).toBe('http://api/v1');
    expect(opts.getAuthHeaders()).toEqual({
      Authorization: 'Bearer screen-token',
    });
  });

  it('dispose() tears down every child handle and clears the mount', () => {
    const composition: ResolvedComposition = {
      id: 'c5',
      name: 'Mixed',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'd',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 0 },
          { kind: 'design', designId: 'd', design: { id: 'd' } as never },
        ),
        placement(
          'l',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 1 },
          { kind: 'livestream', url: 'http://s/live.m3u8' },
        ),
        placement(
          'e',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 2 },
          {
            kind: 'embed',
            mediaAssetId: null,
            url: 'https://example.com/board',
            provider: 'generic',
          },
        ),
      ],
    };
    handle = renderCompositionToDOM(composition, mount, SCREEN, {});
    expect(handle.getPlacementCount()).toBe(3);

    handle.dispose();
    handle = null;
    expect(designDispose).toHaveBeenCalled();
    expect(livestreamDispose).toHaveBeenCalled();
    expect(embedDispose).toHaveBeenCalled();
    expect(mount.querySelector('[data-sc-role="composition-root"]')).toBeNull();
  });

  it('re-apply() fully re-mounts: old placements disposed, new ones built', () => {
    const first: ResolvedComposition = {
      id: 'a',
      name: 'a',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        placement(
          'd1',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 0 },
          { kind: 'design', designId: 'd1', design: { id: 'd1' } as never },
        ),
      ],
    };
    const second: ResolvedComposition = {
      ...first,
      id: 'b',
      placements: [
        placement(
          'l1',
          { x: 0, y: 0, w: 100, h: 100, zIndex: 0 },
          { kind: 'livestream', url: 'http://s/live.m3u8' },
        ),
      ],
    };
    handle = renderCompositionToDOM(first, mount, SCREEN, {});
    handle.apply(second, SCREEN);
    // First design handle was disposed on re-apply; new livestream mounted.
    expect(designDispose).toHaveBeenCalled();
    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(1);
    expect(handle.getPlacementCount()).toBe(1);
  });
});
