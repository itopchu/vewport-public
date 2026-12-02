import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, video } from './fixtures';

describe('renderDesignToDOM — video element', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    // jsdom does not implement HTMLMediaElement.prototype.play/pause/load;
    // stub them so the renderer doesn't throw.
    const proto = HTMLMediaElement.prototype as unknown as {
      play: () => Promise<void>;
      pause: () => void;
      load: () => void;
    };
    proto.play = vi.fn().mockResolvedValue(undefined);
    proto.pause = vi.fn();
    proto.load = vi.fn();
  });

  afterEach(() => {
    host?.remove();
    vi.restoreAllMocks();
  });

  it('mounts a <video>, defaults muted, and calls play()', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      video({ id: 'v1', src: 'https://cdn.example/clip.mp4' }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('v1') as HTMLVideoElement | null;
    expect(el).not.toBeNull();
    expect(el?.tagName).toBe('VIDEO');
    expect(el?.src).toBe('https://cdn.example/clip.mp4');
    expect(el?.muted).toBe(true);
    expect(el?.loop).toBe(true);
    expect(el?.autoplay).toBe(true);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    handle.dispose();
  });

  it('pauses and clears src on dispose', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      video({ id: 'v1', src: 'https://cdn.example/clip.mp4' }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('v1') as HTMLVideoElement | null;
    handle.dispose();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(el?.getAttribute('src')).toBeNull();
  });

  it('sets the poster from videoConfig.posterUrl when present', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      video({
        id: 'v1',
        src: 'https://cdn.example/clip.mp4',
        posterUrl: 'https://cdn.example/poster.jpg',
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('v1') as HTMLVideoElement | null;
    expect(el?.poster).toBe('https://cdn.example/poster.jpg');
    handle.dispose();
  });

  it('leaves the poster unset when videoConfig.posterUrl is absent', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      video({ id: 'v1', src: 'https://cdn.example/clip.mp4' }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('v1') as HTMLVideoElement | null;
    expect(el?.getAttribute('poster')).toBeNull();
    handle.dispose();
  });

  it('honors unmuted + volume, falls back to muted when play() rejects', async () => {
    host = mountContainer();
    const playMock = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'))
      .mockResolvedValueOnce(undefined);
    (HTMLMediaElement.prototype as unknown as { play: () => Promise<void> }).play =
      playMock;

    const design = makeDesign(1920, 1080, [
      video({ id: 'v1', src: 'https://cdn.example/clip.mp4', muted: false, volume: 0.5 }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('v1') as HTMLVideoElement | null;
    // Wait for the rejected play() to flush, the catch handler to run, and
    // the follow-up muted play() to settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(el?.volume).toBe(0.5);
    // Fallback path should have re-muted and called play again.
    expect(el?.muted).toBe(true);
    expect(playMock).toHaveBeenCalledTimes(2);
    handle.dispose();
  });
});
