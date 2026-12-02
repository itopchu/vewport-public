import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaType } from '@vewport/shared-types';

/**
 * MediaPlacementRenderer × adaptive HLS (stabilization 3.1).
 *
 * `mountVideoSource` (the shared hls.js/native-HLS/raw-src mount from
 * `elements/video.ts`) is mocked so these tests pin the ROUTING contract of
 * the composition media placement:
 *
 *   - `hlsUrl` present  → the `<video>` mounts through mountVideoSource
 *     (adaptive path) and `video.src` is NOT set directly;
 *   - `hlsUrl` absent   → progressive `video.src = url`, mountVideoSource
 *     never invoked (today's behaviour, byte-for-byte);
 *   - teardown          → the disposer returned by mountVideoSource runs on
 *     dispose(), and a mount that resolves AFTER the element was swapped
 *     away disposes itself immediately (no leaked hls.js instance).
 *
 * The real mountVideoSource behaviour (kiosk config, retry budgets, Safari
 * native path, raw fallback) is covered by render-video-hls.spec.ts.
 */

// vi.mock factories are hoisted above every declaration in this file, so the
// shared spy must be created via vi.hoisted or the factory would hit the
// temporal dead zone of a plain `const`.
const { mountVideoSource } = vi.hoisted(() => ({ mountVideoSource: vi.fn() }));

vi.mock('../../elements/video', () => ({ mountVideoSource }));

import { MediaPlacementRenderer } from '../media-placement';

const HLS_URL = 'https://api.test/v1/media/player-hls/asset-1/master.m3u8?org=o&exp=9&sig=s';
const RAW_URL = 'https://signed/raw/clip.mp4';

function makeRenderer(mount: HTMLElement): MediaPlacementRenderer {
  return new MediaPlacementRenderer({
    mount,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

function mountedVideo(mount: HTMLElement): HTMLVideoElement {
  const video = mount.querySelector('video');
  expect(video).not.toBeNull();
  return video as HTMLVideoElement;
}

/**
 * Flush the async mount pipeline. `mockResolvedValue` wraps the value in an
 * async implementation, so the `.then` that registers the hls disposer runs
 * several microtask hops after `apply()` — a single `await Promise.resolve()`
 * is NOT enough (verified empirically). A macrotask drains them all.
 */
function flushMount(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe('MediaPlacementRenderer — hlsUrl routing', () => {
  let mount: HTMLElement;
  let hlsDispose: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    hlsDispose = vi.fn();
    mountVideoSource.mockReset();
    mountVideoSource.mockResolvedValue(hlsDispose);
  });

  afterEach(() => {
    mount.remove();
  });

  it('mounts a VIDEO with hlsUrl through mountVideoSource and never sets video.src directly', async () => {
    const renderer = makeRenderer(mount);
    renderer.apply({
      url: RAW_URL,
      hlsUrl: HLS_URL,
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
    });

    const video = mountedVideo(mount);
    expect(mountVideoSource).toHaveBeenCalledTimes(1);
    const [el, manifestArg, rawArg, onFatal] = mountVideoSource.mock.calls[0] as [
      HTMLVideoElement,
      string,
      string,
      (err: Error) => void,
    ];
    expect(el).toBe(video);
    expect(manifestArg).toBe(HLS_URL);
    // The raw progressive url stays as mountVideoSource's internal fallback.
    expect(rawArg).toBe(RAW_URL);
    expect(typeof onFatal).toBe('function');
    // The adaptive path owns the source — no direct src assignment.
    expect(video.getAttribute('src')).toBeNull();

    // Flush the async mount so the disposer is registered.
    await flushMount();
    renderer.dispose();
    expect(hlsDispose).toHaveBeenCalledTimes(1);
  });

  it('keeps the direct progressive src when hlsUrl is absent (mountVideoSource untouched)', () => {
    const renderer = makeRenderer(mount);
    renderer.apply({
      url: RAW_URL,
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
    });

    const video = mountedVideo(mount);
    expect(video.src).toBe(RAW_URL);
    expect(mountVideoSource).not.toHaveBeenCalled();
    renderer.dispose();
  });

  it('surfaces a failure through onFailure only when hls is fatal AND the raw fallback failed too', async () => {
    // mountVideoSource's onFatal contract: it performs the raw-src fallback
    // itself on fatal-budget exhaustion and invokes onFatal only if that
    // progressive fallback ALSO errors (see render-video-hls.spec.ts). The
    // placement must surface that terminal case as a media failure.
    const failures: unknown[] = [];
    const renderer = new MediaPlacementRenderer({
      mount,
      onFailure: (err) => failures.push(err),
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    renderer.apply({
      url: RAW_URL,
      hlsUrl: HLS_URL,
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
    });
    await flushMount();

    mountedVideo(mount).dispatchEvent(new Event('error'));
    expect(failures).toHaveLength(0);
    const onFatal = mountVideoSource.mock.calls[0]?.[3] as (err: Error) => void;
    onFatal(
      new Error('hls fatal and raw fallback failed: network unrecoverable (fragLoadError)'),
    );

    expect(failures).toHaveLength(1);
    expect((failures[0] as Error).message).toContain('raw fallback failed');
    renderer.dispose();
  });

  it('disposes a late-resolving mount immediately when the element was already swapped away', async () => {
    let resolveMount: ((dispose: () => void) => void) | null = null;
    mountVideoSource.mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          resolveMount = resolve;
        }),
    );

    const renderer = makeRenderer(mount);
    renderer.apply({
      url: RAW_URL,
      hlsUrl: HLS_URL,
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
    });
    // Swap to an image BEFORE the hls mount resolves — the video is detached.
    renderer.apply({
      url: 'https://signed/raw/photo.jpg',
      mediaType: MediaType.IMAGE,
      mimeType: 'image/jpeg',
      fitMode: 'cover',
    });

    const lateDispose = vi.fn();
    expect(resolveMount).not.toBeNull();
    (resolveMount as unknown as (dispose: () => void) => void)(lateDispose);
    await flushMount();

    // The late hls.js instance is torn down on arrival, never leaked.
    expect(lateDispose).toHaveBeenCalledTimes(1);
    renderer.dispose();
  });

  it('re-mounts when the same url gains an hlsUrl (transcode completed mid-session)', async () => {
    const renderer = makeRenderer(mount);
    renderer.apply({
      url: RAW_URL,
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
    });
    expect(mountVideoSource).not.toHaveBeenCalled();

    renderer.apply({
      url: RAW_URL,
      hlsUrl: HLS_URL,
      mediaType: MediaType.VIDEO,
      mimeType: 'video/mp4',
      fitMode: 'cover',
    });

    // Same raw url, but the (url, hlsUrl) identity changed → adaptive re-mount.
    expect(mountVideoSource).toHaveBeenCalledTimes(1);
    await flushMount();
    renderer.dispose();
    expect(hlsDispose).toHaveBeenCalledTimes(1);
  });
});
