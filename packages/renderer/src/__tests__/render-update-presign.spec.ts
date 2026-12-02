import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, video } from './fixtures';

/**
 * Presign-rotation reconciliation pin (player Sprint 4.3).
 *
 * The player's 6h URL refresh routes an identity-unchanged, presign-rotated
 * design through `handle.update()`. The video source fingerprint
 * (`(hlsManifestUrl ?? '') + '|' + src`, see elements/video.ts) deliberately
 * does NOT strip the rotating `?X-Amz-…` query: a rotated presign MUST
 * re-mount the SOURCE so the fresh URL reaches the element before the old
 * one expires (a fingerprint that ignored X-Amz would leave the mounted
 * element on the dying URL — a future 403). What must never happen is a
 * teardown of the ELEMENT itself: patchNode reuses the same `<video>` node,
 * so playback state, layout, and listeners survive and there is no
 * remove/re-append flash.
 *
 * Pinned here:
 *   - rotation → same `<video>` instance, still attached, `src` swapped to
 *     the fresh URL, source re-mounted exactly once more;
 *   - byte-identical update → NO source re-mount (fingerprint match, no
 *     hls/media-pipeline thrash);
 *   - dispose is never involved in either path.
 */

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

describe('renderDesignToDOM.update — presigned-URL rotation on a video element', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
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

  it('X-Amz rotation keeps the SAME element attached and swaps only the source', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      video({ id: 'v1', src: 'https://s3.example/clip.mp4?X-Amz-Signature=aaa' }),
    ]);
    const handle = renderDesignToDOM(design, host);
    await flush(); // let the async source mount record its fingerprint
    const el = handle.getElementById('v1') as HTMLVideoElement;
    expect(el).not.toBeNull();
    const loadsAfterMount = (HTMLMediaElement.prototype.load as ReturnType<typeof vi.fn>)
      .mock.calls.length;

    handle.update(
      makeDesign(1920, 1080, [
        video({ id: 'v1', src: 'https://s3.example/clip.mp4?X-Amz-Signature=bbb' }),
      ]),
    );
    await flush();

    // The ELEMENT was reconciled, not torn down: same node, still on stage.
    const after = handle.getElementById('v1') as HTMLVideoElement;
    expect(after).toBe(el);
    expect(el.isConnected).toBe(true);
    // The SOURCE was re-mounted with the fresh presign — the renewal the
    // forced refresh exists for.
    expect(el.src).toBe('https://s3.example/clip.mp4?X-Amz-Signature=bbb');
    expect(
      (HTMLMediaElement.prototype.load as ReturnType<typeof vi.fn>).mock.calls
        .length,
    ).toBe(loadsAfterMount + 1);

    handle.dispose();
  });

  it('a byte-identical update never re-mounts the source (fingerprint match)', async () => {
    host = mountContainer();
    const src = 'https://s3.example/clip.mp4?X-Amz-Signature=aaa';
    const handle = renderDesignToDOM(
      makeDesign(1920, 1080, [video({ id: 'v1', src })]),
      host,
    );
    await flush();
    const el = handle.getElementById('v1') as HTMLVideoElement;
    const loadsAfterMount = (HTMLMediaElement.prototype.load as ReturnType<typeof vi.fn>)
      .mock.calls.length;

    handle.update(makeDesign(1920, 1080, [video({ id: 'v1', src })]));
    await flush();

    expect(handle.getElementById('v1')).toBe(el);
    expect(el.isConnected).toBe(true);
    expect(el.src).toBe(src);
    // No source churn: the mounted fingerprint matched, so no re-mount and
    // no extra load().
    expect(
      (HTMLMediaElement.prototype.load as ReturnType<typeof vi.fn>).mock.calls
        .length,
    ).toBe(loadsAfterMount);

    handle.dispose();
  });
});
