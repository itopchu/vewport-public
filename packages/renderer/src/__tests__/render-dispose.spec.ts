import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { group, image, makeDesign, mountContainer, rect, video } from './fixtures';

describe('renderDesignToDOM — dispose', () => {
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

  it('detaches the stage and releases media resources', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      rect({ id: 'r1' }),
      image({ id: 'i1', src: 'https://cdn.example/a.png' }),
      video({ id: 'v1', src: 'https://cdn.example/a.mp4' }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const img = handle.getElementById('i1') as HTMLImageElement | null;
    expect(img?.src).toBe('https://cdn.example/a.png');

    handle.dispose();

    expect(host.querySelector('.sc-viewport')).toBeNull();
    expect(handle.getElementById('r1')).toBeNull();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  });

  it('fully releases a video nested inside a GROUP (pause + src cleared + load)', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      group({
        id: 'g1',
        objects: [video({ id: 'gv1', src: 'https://cdn.example/g.mp4' })],
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const vid = host.querySelector('video');
    expect(vid).not.toBeNull();

    handle.dispose();

    // The grouped video must go through the FULL disposer: without load()
    // Chrome keeps the decoder alive even after src is cleared.
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
    expect(vid?.getAttribute('src')).toBeNull();
  });
});
