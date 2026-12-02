import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isHlsUrl,
  toEmbedUrl,
  renderLivestreamToDOM,
} from '../elements/livestream';

/**
 * Livestream vertical (2026-05-18) — full-screen livestream renderer.
 *
 * Covers:
 *   - `isHlsUrl` / `toEmbedUrl` URL classification + watch→embed rewrites.
 *   - HLS URL → `<video>` mounted via the shared hls.js path.
 *   - Embed URL → sandboxed `<iframe>` with the rewritten src.
 *   - `dispose()` tears down hls.js and detaches from the mount.
 */

interface FakeHlsInstance {
  loadSource: ReturnType<typeof vi.fn>;
  attachMedia: ReturnType<typeof vi.fn>;
  startLoad: ReturnType<typeof vi.fn>;
  recoverMediaError: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
}

const HLS_EVENTS = { ERROR: 'hlsError', FRAG_BUFFERED: 'hlsFragBuffered' };
const HLS_ERROR_TYPES = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' };

const hlsInstances: FakeHlsInstance[] = [];

vi.mock('hls.js', () => {
  // video.ts wires `hls.on(Hls.Events.*)` and reads `Hls.ErrorTypes.*`
  // immediately after construction, before `loadSource` — so the mock must
  // carry those statics + an `on` method, or the mount throws right after
  // `new Hls()` and loadSource is never reached.
  class Hls implements FakeHlsInstance {
    static isSupported(): boolean {
      return true;
    }
    static Events = HLS_EVENTS;
    static ErrorTypes = HLS_ERROR_TYPES;
    loadSource = vi.fn();
    attachMedia = vi.fn();
    startLoad = vi.fn();
    recoverMediaError = vi.fn();
    destroy = vi.fn();
    on = vi.fn();
    constructor() {
      hlsInstances.push(this);
    }
  }
  return { default: Hls };
});

describe('livestream URL classification', () => {
  it('detects .m3u8 as HLS (with/without query + fragment)', () => {
    expect(isHlsUrl('https://cdn.example/live/master.m3u8')).toBe(true);
    expect(isHlsUrl('https://cdn.example/live/master.m3u8?token=abc')).toBe(
      true,
    );
    expect(isHlsUrl('https://cdn.example/live/master.M3U8#x')).toBe(true);
    expect(isHlsUrl('https://youtube.com/watch?v=abc')).toBe(false);
    expect(isHlsUrl('https://example.com/page')).toBe(false);
  });

  it('rewrites YouTube watch + youtu.be URLs to the privacy-preserving embed player', () => {
    // `toEmbedUrl` now delegates to the shared `detectEmbed`, which always
    // uses the youtube-nocookie host and autoplay/mute/loop params (GDPR).
    const expected =
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1&autoplay=1&mute=1&loop=1&playlist=dQw4w9WgXcQ';
    expect(toEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(expected);
    expect(toEmbedUrl('https://youtu.be/dQw4w9WgXcQ')).toBe(expected);
    // An already-embed URL is re-normalised to the nocookie host too.
    expect(toEmbedUrl('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe(expected);
  });

  it('rewrites Vimeo URLs and passes generic webpages through', () => {
    expect(toEmbedUrl('https://vimeo.com/76979871')).toBe(
      'https://player.vimeo.com/video/76979871?autoplay=1&muted=1&loop=1',
    );
    expect(toEmbedUrl('https://example.com/dashboard')).toBe(
      'https://example.com/dashboard',
    );
  });

  it('rejects non-http(s) input', () => {
    expect(toEmbedUrl('javascript:alert(1)')).toBeNull();
    expect(toEmbedUrl('not a url')).toBeNull();
  });
});

describe('renderLivestreamToDOM', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    hlsInstances.length = 0;
    // Force the hls.js path: jsdom's canPlayType is unreliable for the HLS MIME
    // (a non-empty result would route to the Safari-native branch, so no hls.js
    // instance is created). Mirror render-video-hls.spec's explicit stub.
    vi.spyOn(HTMLVideoElement.prototype, 'canPlayType').mockReturnValue('');
    // jsdom doesn't implement HTMLMediaElement load()/play(); the livestream
    // renderer calls both after mounting. Stub them so they no-op cleanly.
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {
      /* no-op */
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mount.remove();
  });

  it('mounts an HLS <video> via hls.js for a .m3u8 URL', async () => {
    const handle = renderLivestreamToDOM(
      'https://cdn.example/live/master.m3u8',
      mount,
    );

    // The <video> element is mounted synchronously…
    const video = mount.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.dataset['rendererType']).toBe('livestream-hls');

    // …but mountVideoSource attaches hls.js via a dynamic `import('hls.js')`,
    // which settles over an indeterminate number of microtasks. Poll for the
    // instance instead of guessing a fixed flush count.
    await vi.waitFor(() => expect(hlsInstances.length).toBe(1));
    expect(hlsInstances[0]?.loadSource).toHaveBeenCalledWith(
      'https://cdn.example/live/master.m3u8',
    );

    handle.dispose();
    expect(hlsInstances[0]?.destroy).toHaveBeenCalledTimes(1);
    expect(mount.querySelector('[data-sc-role="livestream"]')).toBeNull();
  });

  it('mounts a sandboxed <iframe> with the embed src for a YouTube URL', () => {
    const handle = renderLivestreamToDOM(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      mount,
    );
    const iframe = mount.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('src')).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1&autoplay=1&mute=1&loop=1&playlist=dQw4w9WgXcQ',
    );
    expect(iframe?.getAttribute('allow')).toContain('autoplay');
    // The embed iframe must be sandboxed so a hostile page cannot hijack the
    // kiosk — same policy as the standalone embed renderer.
    expect(iframe?.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin allow-presentation allow-popups',
    );
    expect(hlsInstances.length).toBe(0);

    handle.dispose();
    expect(mount.querySelector('[data-sc-role="livestream"]')).toBeNull();
  });

  it('frames a generic webpage URL unchanged', () => {
    const handle = renderLivestreamToDOM('https://example.com/board', mount);
    const iframe = mount.querySelector('iframe');
    expect(iframe?.getAttribute('src')).toBe('https://example.com/board');
    handle.dispose();
  });

  // ---- handle.update() — in-place URL rotation (Sprint 4.3 follow-up) ----

  it('update() re-mounts a rotated HLS URL into the SAME <video> (old hls.js destroyed, element preserved)', async () => {
    const handle = renderLivestreamToDOM(
      'https://cdn.example/live/master.m3u8?X-Amz-Signature=aaa',
      mount,
    );
    const video = mount.querySelector('video');
    expect(video).not.toBeNull();
    await vi.waitFor(() => expect(hlsInstances.length).toBe(1));

    expect(
      handle.update('https://cdn.example/live/master.m3u8?X-Amz-Signature=bbb'),
    ).toBe(true);
    await vi.waitFor(() => expect(hlsInstances.length).toBe(2));

    // The previous session was torn down and the fresh manifest attached to
    // the SAME element — no wrapper churn, no re-created <video>.
    expect(hlsInstances[0]?.destroy).toHaveBeenCalledTimes(1);
    expect(hlsInstances[1]?.loadSource).toHaveBeenCalledWith(
      'https://cdn.example/live/master.m3u8?X-Amz-Signature=bbb',
    );
    expect(hlsInstances[1]?.attachMedia).toHaveBeenCalledWith(video);
    expect(mount.querySelectorAll('video')).toHaveLength(1);
    expect(mount.querySelector('video')).toBe(video);

    // dispose after an update still tears the live session down cleanly.
    handle.dispose();
    expect(hlsInstances[1]?.destroy).toHaveBeenCalledTimes(1);
    expect(mount.querySelector('[data-sc-role="livestream"]')).toBeNull();
  });

  it('update() swaps an embed iframe src in place (same element)', () => {
    const handle = renderLivestreamToDOM(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      mount,
    );
    const iframe = mount.querySelector('iframe');
    expect(iframe).not.toBeNull();

    expect(handle.update('https://www.youtube.com/watch?v=oHg5SJYRHA0')).toBe(
      true,
    );
    expect(mount.querySelectorAll('iframe')).toHaveLength(1);
    expect(mount.querySelector('iframe')).toBe(iframe);
    // The watch URL was re-run through the shared embed transform.
    expect(iframe?.getAttribute('src')).toContain(
      'youtube-nocookie.com/embed/oHg5SJYRHA0',
    );
    expect(hlsInstances.length).toBe(0);

    handle.dispose();
  });

  it('update() declines a transport flip (returns false, mount untouched)', async () => {
    const hls = renderLivestreamToDOM(
      'https://cdn.example/live/master.m3u8',
      mount,
    );
    await vi.waitFor(() => expect(hlsInstances.length).toBe(1));
    expect(hls.update('https://example.com/board')).toBe(false);
    expect(hlsInstances[0]?.destroy).not.toHaveBeenCalled();
    expect(mount.querySelector('video')).not.toBeNull();
    hls.dispose();

    const embed = renderLivestreamToDOM('https://example.com/board', mount);
    expect(embed.update('https://cdn.example/live/master.m3u8')).toBe(false);
    expect(mount.querySelector('iframe')).not.toBeNull();
    embed.dispose();
  });

  it('update() after dispose returns false', () => {
    const handle = renderLivestreamToDOM('https://example.com/board', mount);
    handle.dispose();
    expect(handle.update('https://example.com/other')).toBe(false);
  });
});
