import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaType } from '@vewport/shared-types';
import { MediaPlacementRenderer } from '../MediaPlacementRenderer';

/**
 * MediaPlacementRenderer — video sound (SOUND vertical).
 *
 * Digital signage defaults to MUTED. These tests pin the contract:
 *   - a video spec that omits `muted` ⇒ muted (today's behaviour);
 *   - `muted: false` + `volume` ⇒ an audible video at that volume;
 *   - an out-of-range volume is clamped to 0..1;
 *   - image media is unaffected by muted/volume.
 *
 * jsdom doesn't implement HTMLMediaElement.play/pause/load — stubbed so the
 * `<video>` the renderer builds doesn't throw.
 */
describe('MediaPlacementRenderer — video sound', () => {
  let mount: HTMLElement;
  let renderer: MediaPlacementRenderer;

  beforeEach(() => {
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
    renderer = new MediaPlacementRenderer({ mount });
  });

  afterEach(() => {
    renderer.dispose();
    mount.remove();
    vi.restoreAllMocks();
  });

  it('defaults a video to muted when `muted` is omitted', () => {
    renderer.apply({
      url: 'http://vid/clip.mp4',
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
    });
    const video = mount.querySelector<HTMLVideoElement>('video');
    expect(video).not.toBeNull();
    expect(video?.muted).toBe(true);
    // Volume defaults to full even while muted.
    expect(video?.volume).toBeCloseTo(1);
  });

  it('honours muted=false + an explicit volume', () => {
    renderer.apply({
      url: 'http://vid/clip.mp4',
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
      muted: false,
      volume: 0.25,
    });
    const video = mount.querySelector<HTMLVideoElement>('video');
    expect(video?.muted).toBe(false);
    expect(video?.volume).toBeCloseTo(0.25);
  });

  it('clamps an out-of-range volume into 0..1', () => {
    renderer.apply({
      url: 'http://vid/clip.mp4',
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
      muted: false,
      volume: 4,
    });
    const video = mount.querySelector<HTMLVideoElement>('video');
    expect(video?.volume).toBeCloseTo(1);
  });

  it('falls back to muted playback when an unmuted autoplay is rejected', async () => {
    const playMock = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'))
      .mockResolvedValueOnce(undefined);
    (HTMLMediaElement.prototype as unknown as { play: () => Promise<void> }).play =
      playMock;

    renderer.apply({
      url: 'http://vid/clip.mp4',
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
      muted: false,
      volume: 0.8,
    });
    const video = mount.querySelector<HTMLVideoElement>('video');
    // Flush the rejected play() then the follow-up muted play().
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(playMock).toHaveBeenCalledTimes(2);
    expect(video?.muted).toBe(true);
  });

  it('does not add muted/volume controls to image media', () => {
    renderer.apply({
      url: 'http://img/x.png',
      mediaType: MediaType.IMAGE,
      mimeType: 'image/png',
      fitMode: 'cover',
      muted: false,
      volume: 0.5,
    });
    // An image renders an <img>, not a <video> — sound fields are inert.
    expect(mount.querySelector('img')).not.toBeNull();
    expect(mount.querySelector('video')).toBeNull();
  });
});
