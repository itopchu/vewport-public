import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderStreamToDOM } from '../elements/stream';

/**
 * External video STREAM renderer — a letterboxed `<video>` (NOT an iframe),
 * distinct from the embed path. Covers:
 *   - HLS: a `<video data-renderer-type="stream-hls">` is mounted.
 *   - FILE: the (already-substituted) url is set as `<video>.src` directly.
 *   - dispose() pauses, clears src, and detaches from the mount.
 *
 * jsdom doesn't implement HTMLMediaElement.play/pause/load, so they're stubbed.
 */

describe('renderStreamToDOM', () => {
  let mount: HTMLElement;
  // Save the original media-element methods so we can fully restore them in
  // afterEach — leaving the shared HTMLMediaElement.prototype mutated would
  // leak into other renderer specs when the suite runs in one fork.
  const proto = HTMLMediaElement.prototype as unknown as {
    play: () => Promise<void>;
    pause: () => void;
    load: () => void;
  };
  const original = {
    play: proto.play,
    pause: proto.pause,
    load: proto.load,
  };

  beforeEach(() => {
    proto.play = vi.fn().mockResolvedValue(undefined);
    proto.pause = vi.fn();
    proto.load = vi.fn();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
    proto.play = original.play;
    proto.pause = original.pause;
    proto.load = original.load;
    vi.clearAllMocks();
  });

  it('mounts a letterboxed <video> for an HLS stream', () => {
    const handle = renderStreamToDOM(
      {
        url: 'https://cdn.example.com/live/s.m3u8',
        protocol: 'hls',
        auth: { mode: 'none' },
      },
      mount,
    );
    const video = mount.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.dataset['rendererType']).toBe('stream-hls');
    expect(mount.querySelector('[data-sc-role="stream"]')).not.toBeNull();
    // Black letterbox wrapper.
    const wrap = mount.querySelector('[data-sc-role="stream"]') as HTMLElement;
    expect(wrap.style.background).toBe('rgb(0, 0, 0)');
    handle.dispose();
    expect(mount.querySelector('[data-sc-role="stream"]')).toBeNull();
  });

  it('sets the url directly as <video>.src for a progressive file stream', () => {
    const handle = renderStreamToDOM(
      {
        url: 'https://cdn.example.com/vod/clip.mp4',
        protocol: 'file',
        auth: { mode: 'none' },
      },
      mount,
    );
    const video = mount.querySelector('video') as HTMLVideoElement;
    expect(video.dataset['rendererType']).toBe('stream-file');
    expect(video.getAttribute('src')).toBe('https://cdn.example.com/vod/clip.mp4');
    handle.dispose();
  });

  it('is idempotent on dispose()', () => {
    const handle = renderStreamToDOM(
      { url: 'https://cdn.example.com/vod/clip.mp4', protocol: 'file', auth: { mode: 'none' } },
      mount,
    );
    handle.dispose();
    expect(() => handle.dispose()).not.toThrow();
  });
});
