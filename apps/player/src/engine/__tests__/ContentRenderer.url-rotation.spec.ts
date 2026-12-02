import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type {
  DesignData,
  ResolvedPlaylist,
  ResolvedVideoWall,
  ScreenContentPayload,
} from '@vewport/shared-types';

/**
 * Sprint-4 item 4.3 — the ContentRenderer half of the forced-refresh fix.
 *
 * When the PlayerEngine routes a signed-URL rotation through setContent as a
 * NORMAL apply, the per-kind arm must reconcile in place rather than tear
 * down. Two arms had the detached-DOM sibling of the Sprint 4.4 playlist bug:
 *
 *   - DESIGN: the arm wiped `contentRoot.innerHTML` before EVERY apply. On a
 *     same-design re-apply, DesignRenderer patches in place via
 *     `handle.update()` — against a stage the wipe had just DETACHED. Black
 *     screen until the next design swap.
 *   - VIDEO WALL: VideoWallRenderer caches its root element across applies
 *     (`this.root ?? buildRoot()`); the pre-apply wipe detached that root, so
 *     a wall re-apply rebuilt every zone into an off-DOM tree. Black wall.
 *
 * Fix under test: the wipe runs ONLY when a fresh renderer is about to mount
 * (clearing placeholder/sleep DOM); a live renderer's DOM is never detached.
 * Also pinned: a same-design re-apply carries the rotated URLs into
 * `handle.update()` (the fresh presign reaches the reconciler), a design SWAP
 * still re-mounts, and the fresh-mount wipe still clears foreign DOM.
 *
 * Sprint 4.3 FOLLOW-UPS (the two flash cases the original commit recorded as
 * remaining) are pinned here too:
 *   - VIDEO WALL: a same-geometry re-apply now reconciles per zone — runner
 *     instances and zone DOM survive; only a real geometry change rebuilds.
 *   - LIVESTREAM: a rotation-only re-apply routes into the handle's new
 *     `update()` seam (same-transport source swap) instead of a teardown.
 */

// --- AnimationRunner mock: everything resolves immediately so DesignRenderer
// swaps complete on microtasks (used by both ContentRenderer and
// DesignRenderer). ---
vi.mock('../AnimationRunner', () => ({
  AnimationRunner: class {
    playDesign = vi.fn(() => Promise.resolve());
    fadeOut = vi.fn(() => Promise.resolve());
    fadeIn = vi.fn(() => Promise.resolve());
    killAll = vi.fn();
  },
}));

// --- renderer mock: renderDesignToDOM APPENDS a viewport+stage (attachment
// is the assertion subject) and exposes an update spy; the rest mirrors
// ContentRenderer.reconcile.spec.ts. ---
interface FakeDesignHandle {
  stage: HTMLElement;
  viewport: HTMLElement;
  dispose: Mock;
  update: Mock;
}

const { designHandles, renderDesignToDOMMock } = vi.hoisted(() => {
  const designHandles: FakeDesignHandle[] = [];
  const renderDesignToDOMMock = vi.fn(
    (_design: DesignData, container: HTMLElement): FakeDesignHandle => {
      const viewport = document.createElement('div');
      viewport.className = 'sc-viewport';
      const stage = document.createElement('div');
      stage.className = 'sc-stage';
      viewport.appendChild(stage);
      container.appendChild(viewport);
      const handle: FakeDesignHandle = {
        stage,
        viewport,
        dispose: vi.fn(() => {
          viewport.parentNode?.removeChild(viewport);
        }),
        update: vi.fn(),
      };
      designHandles.push(handle);
      return handle;
    },
  );
  return { designHandles, renderDesignToDOMMock };
});

// --- livestream mock: handle carries the new update() seam (Sprint 4.3
// follow-up) plus a registry so the reconcile tests can assert on it. ---
interface FakeLivestreamHandle {
  el: HTMLElement;
  update: Mock;
  dispose: Mock;
}

const { livestreamHandles, renderLivestreamToDOMMock } = vi.hoisted(() => {
  const livestreamHandles: FakeLivestreamHandle[] = [];
  const renderLivestreamToDOMMock = vi.fn(
    (_url: string, mount: HTMLElement): FakeLivestreamHandle => {
      const el = document.createElement('div');
      el.dataset['scRole'] = 'livestream';
      mount.appendChild(el);
      const handle: FakeLivestreamHandle = {
        el,
        update: vi.fn(() => true),
        dispose: vi.fn(() => {
          el.parentNode?.removeChild(el);
        }),
      };
      livestreamHandles.push(handle);
      return handle;
    },
  );
  return { livestreamHandles, renderLivestreamToDOMMock };
});

vi.mock('@vewport/renderer', () => ({
  ensureFontsReady: vi.fn(() => Promise.resolve()),
  renderDesignToDOM: renderDesignToDOMMock,
  renderCompositionToDOM: vi.fn(),
  renderLivestreamToDOM: renderLivestreamToDOMMock,
  runTransition: vi.fn(() => Promise.resolve()),
}));

vi.mock('@vewport/animation-engine', () => ({
  playEmphasisLoop: vi.fn(),
}));

// Zone runners build CompositionRenderers per item — stub them out.
const { compositionApply, compositionDispose } = vi.hoisted(() => ({
  compositionApply: vi.fn(),
  compositionDispose: vi.fn(),
}));
vi.mock('../CompositionRenderer', () => ({
  CompositionRenderer: class {
    apply = compositionApply;
    dispose = compositionDispose;
  },
}));

vi.mock('../../utils/env', () => ({
  env: { apiUrl: 'http://localhost:4000/v1' },
}));
vi.mock('../../utils/storage', () => ({
  getStoredToken: () => 'tok',
}));

// Imported after the mocks are registered.
import { ContentRenderer } from '../ContentRenderer';
import { VideoWallRenderer } from '../VideoWallRenderer';

/** Let queued DesignRenderer applies / runner transitions reach commit. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

function makeDesign(url: string): DesignData {
  return {
    version: 1,
    width: 1920,
    height: 1080,
    backgroundColor: '#000000',
    canvasJSON: {
      objects: [
        {
          type: 'rect',
          data: {
            id: 'el-1',
            videoConfig: { src: url },
          },
        },
      ],
    },
    layerConfig: [],
    animationConfig: {},
    metadata: {
      lastModified: '2026-07-15T00:00:00.000Z',
      engineVersion: '0.0.0-test',
    },
  } as unknown as DesignData;
}

function designPayload(designId: string, url: string): ScreenContentPayload {
  return {
    kind: 'design',
    design: makeDesign(url),
    designId,
    designName: 'Menu ' + designId,
    assignedAt: '2026-07-15T00:00:00.000Z',
    reason: 'assigned',
  };
}

function wallPayload(sig: string, zoneW = 960): ScreenContentPayload {
  const playlist = {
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
          placements: [],
        },
        durationSeconds: 10,
        transition: { type: 'none', durationMs: 0 },
        advance: null,
        // The rotating presign rides in the item so a wall re-apply is a
        // realistic URL-rotation payload (contents unused by the mocks).
        url: 'https://s3.example.com/z.mp4?X-Amz-Signature=' + sig,
      },
    ],
  } as unknown as ResolvedPlaylist;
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
          rect: { x: 0, y: 0, w: zoneW, h: 1080 },
          playlist,
        },
      ],
    } as unknown as ResolvedVideoWall,
    assignedAt: '2026-07-15T00:00:00.000Z',
    reason: 'assigned',
  };
}

function livestreamPayload(url: string): ScreenContentPayload {
  return {
    kind: 'livestream',
    url,
    assignedAt: '2026-07-15T00:00:00.000Z',
    reason: 'assigned',
  };
}

describe('ContentRenderer — design arm reconciles in place (4.3)', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    designHandles.length = 0;
    renderDesignToDOMMock.mockClear();
    compositionApply.mockClear();
    compositionDispose.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('a same-design re-apply keeps the SAME attached stage and routes the rotated URL into handle.update()', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(designPayload('d1', 'https://s3/x.mp4?X-Amz-Signature=aaa'));
    await flush();

    expect(renderDesignToDOMMock).toHaveBeenCalledTimes(1);
    const handle = designHandles[0]!;
    expect(handle.viewport.isConnected).toBe(true);

    // Forced URL-rotation refresh routed through the normal apply: same
    // design id, rotated presign. Before the fix, the pre-apply wipe
    // detached the viewport and update() patched an off-DOM tree — black.
    cr.setContent(designPayload('d1', 'https://s3/x.mp4?X-Amz-Signature=bbb'));
    await flush();

    // No re-mount, no dispose — the very same subtree is still on screen.
    expect(renderDesignToDOMMock).toHaveBeenCalledTimes(1);
    expect(handle.dispose).not.toHaveBeenCalled();
    expect(handle.viewport.isConnected).toBe(true);
    expect(mount.querySelector('.sc-viewport')).toBe(handle.viewport);

    // The fresh presign reached the reconciler (patch path, not teardown).
    expect(handle.update).toHaveBeenCalledTimes(1);
    const updated = handle.update.mock.calls[0]![0] as DesignData;
    expect(JSON.stringify(updated.canvasJSON)).toContain('X-Amz-Signature=bbb');

    cr.unmount();
  });

  it('a design SWAP (different id) still re-mounts fresh', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(designPayload('d1', 'https://s3/x.mp4?X-Amz-Signature=aaa'));
    await flush();
    const first = designHandles[0]!;

    cr.setContent(designPayload('d2', 'https://s3/y.mp4?X-Amz-Signature=aaa'));
    await flush();

    expect(renderDesignToDOMMock).toHaveBeenCalledTimes(2);
    expect(first.dispose).toHaveBeenCalled();
    const second = designHandles[1]!;
    expect(second.viewport.isConnected).toBe(true);
    expect(first.viewport.isConnected).toBe(false);

    cr.unmount();
  });

  it('a fresh design mount still wipes foreign DOM (placeholder → design)', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.renderPlaceholder({
      name: 'Lobby',
      id: 's1',
    } as unknown as Parameters<ContentRenderer['renderPlaceholder']>[0]);
    expect(mount.textContent ?? '').toContain('Waiting for content');

    cr.setContent(designPayload('d1', 'https://s3/x.mp4?X-Amz-Signature=aaa'));
    await flush();

    expect(mount.textContent ?? '').not.toContain('Waiting for content');
    expect(mount.querySelector('.sc-viewport')).not.toBeNull();

    cr.unmount();
  });
});

describe('ContentRenderer — video-wall arm reconciles a rotation-only re-apply in place (4.3 follow-up)', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    designHandles.length = 0;
    livestreamHandles.length = 0;
    renderDesignToDOMMock.mockClear();
    renderLivestreamToDOMMock.mockClear();
    compositionApply.mockClear();
    compositionDispose.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('a same-geometry wall re-apply keeps the SAME root AND the SAME zone element/runner (no rebuild storm)', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(wallPayload('aaa'));
    await flush();

    const root = mount.querySelector<HTMLElement>(
      '[data-sc-role="videowall-root"]',
    );
    expect(root).not.toBeNull();
    const zone = root!.querySelector<HTMLElement>(
      '[data-sc-role="videowall-zone"]',
    );
    expect(zone).not.toBeNull();
    expect(compositionApply).toHaveBeenCalledTimes(1);

    // URL-rotation re-apply of the SAME wall (identical geometry): the
    // renderer reconciles — the zone keeps its PlaylistRunner and the
    // committed composition layer instead of a teardown + rebuild (which
    // used to flash/restart the whole wall on every 6h presign renewal).
    cr.setContent(wallPayload('bbb'));
    await flush();

    const rootsAfter = mount.querySelectorAll('[data-sc-role="videowall-root"]');
    expect(rootsAfter).toHaveLength(1);
    expect(rootsAfter[0]).toBe(root); // the cached root, still attached
    expect(root!.isConnected).toBe(true);
    const zonesAfter = root!.querySelectorAll('[data-sc-role="videowall-zone"]');
    expect(zonesAfter).toHaveLength(1);
    expect(zonesAfter[0]).toBe(zone); // the SAME zone element — no rebuild
    // The zone item's composition bytes are unchanged (only the item-level
    // presign rotated), so the visible layer was never re-rendered or
    // disposed — zero flash.
    expect(compositionApply).toHaveBeenCalledTimes(1);
    expect(compositionDispose).not.toHaveBeenCalled();
    // Watchdog surface unchanged: a wall never exposes a top-level playhead.
    expect(cr.getPlaylistPlayhead()).toBeNull();

    cr.unmount();
  });

  it('a wall GEOMETRY change still rebuilds zones into the same attached root', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(wallPayload('aaa'));
    await flush();
    const root = mount.querySelector<HTMLElement>(
      '[data-sc-role="videowall-root"]',
    );
    const zone = root!.querySelector<HTMLElement>(
      '[data-sc-role="videowall-zone"]',
    );

    // A real wall edit (zone rect change) falls back to the full rebuild.
    cr.setContent(wallPayload('aaa', 800));
    await flush();

    expect(root!.isConnected).toBe(true);
    const zonesAfter = root!.querySelectorAll<HTMLElement>(
      '[data-sc-role="videowall-zone"]',
    );
    expect(zonesAfter).toHaveLength(1);
    expect(zonesAfter[0]).not.toBe(zone); // rebuilt, not reconciled
    expect(zonesAfter[0]!.style.width).toBe('800px');

    cr.unmount();
  });
});

describe('ContentRenderer — livestream arm patches a rotated URL in place (4.3 follow-up)', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    designHandles.length = 0;
    livestreamHandles.length = 0;
    renderDesignToDOMMock.mockClear();
    renderLivestreamToDOMMock.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('a same-stream re-apply with a rotated presign routes into handle.update() — no dispose, no re-mount', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(
      livestreamPayload('https://s3.example.com/live/feed.m3u8?X-Amz-Signature=aaa'),
    );
    expect(renderLivestreamToDOMMock).toHaveBeenCalledTimes(1);
    const handle = livestreamHandles[0]!;

    // Forced URL-rotation refresh routed through the normal apply: same
    // stream identity (signature-normalized), rotated presign bytes.
    cr.setContent(
      livestreamPayload('https://s3.example.com/live/feed.m3u8?X-Amz-Signature=bbb'),
    );

    expect(renderLivestreamToDOMMock).toHaveBeenCalledTimes(1); // no re-mount
    expect(handle.dispose).not.toHaveBeenCalled();
    expect(handle.update).toHaveBeenCalledTimes(1);
    expect(handle.update.mock.calls[0]![0]).toBe(
      'https://s3.example.com/live/feed.m3u8?X-Amz-Signature=bbb',
    );
    // Watchdog surface unchanged: livestreams expose no playlist playhead.
    expect(cr.getPlaylistPlayhead()).toBeNull();

    cr.unmount();
  });

  it('a genuinely different source (normalized URLs differ) still re-mounts fresh', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(
      livestreamPayload('https://s3.example.com/live/feed.m3u8?X-Amz-Signature=aaa'),
    );
    const first = livestreamHandles[0]!;

    cr.setContent(
      livestreamPayload('https://s3.example.com/live/other.m3u8?X-Amz-Signature=aaa'),
    );

    expect(first.update).not.toHaveBeenCalled();
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(renderLivestreamToDOMMock).toHaveBeenCalledTimes(2);

    cr.unmount();
  });
});

/**
 * FX1 — livestream must survive a placeholder interlude. renderPlaceholder()
 * (config refetch resolving to no content: schedule window end, unassign,
 * reconnect resync) tears down every renderer and wipes the content root. It
 * used to skip disposeLivestream(): the handle + tracked URL survived while
 * the wrapper sat DETACHED, so a later re-apply of the same/rotated stream
 * URL took the in-place reconcile gate and skipped / update()d into off-DOM
 * nodes — 'Waiting for content…' on screen forever while hls.js streamed
 * into the void. Pinned here: (1) renderPlaceholder disposes the livestream
 * like every other teardown, and (2) the reconcile gate itself refuses a
 * detached wrapper and falls through to the full re-mount (defense in depth
 * against any OTHER path that wipes the root under a live handle).
 */
describe('ContentRenderer — livestream survives a placeholder interlude (FX1)', () => {
  const STREAM_A = 'https://s3.example.com/live/lobby.m3u8?X-Amz-Signature=aaa';
  const STREAM_B = 'https://s3.example.com/live/lobby.m3u8?X-Amz-Signature=bbb';

  let mount: HTMLElement;

  const fakeScreen = (): Parameters<ContentRenderer['renderPlaceholder']>[0] =>
    ({
      name: 'Lobby',
      id: 's1',
    }) as unknown as Parameters<ContentRenderer['renderPlaceholder']>[0];

  beforeEach(() => {
    designHandles.length = 0;
    livestreamHandles.length = 0;
    renderDesignToDOMMock.mockClear();
    renderLivestreamToDOMMock.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('renderPlaceholder disposes the livestream handle like every other teardown path', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestreamPayload(STREAM_A));
    const handle = livestreamHandles[0]!;
    expect(handle.el.isConnected).toBe(true);

    cr.renderPlaceholder(fakeScreen());

    expect(handle.dispose).toHaveBeenCalledTimes(1);
    expect(mount.textContent ?? '').toContain('Waiting for content');
    expect(mount.querySelector('[data-sc-role="livestream"]')).toBeNull();

    cr.unmount();
  });

  it('livestream → placeholder → SAME URL re-apply mounts FRESH: livestream visible, placeholder gone', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestreamPayload(STREAM_A));
    const first = livestreamHandles[0]!;

    // Config refetch resolved to no content (schedule window end / unassign).
    cr.renderPlaceholder(fakeScreen());
    expect(mount.textContent ?? '').toContain('Waiting for content');

    // Window reopens / re-assign delivers the byte-identical URL. Before the
    // fix this pure-skipped against the detached wrapper: placeholder stayed
    // on screen forever while the snapshot claimed the stream was playing.
    cr.setContent(livestreamPayload(STREAM_A));

    expect(renderLivestreamToDOMMock).toHaveBeenCalledTimes(2); // full re-mount
    expect(first.update).not.toHaveBeenCalled();
    const second = livestreamHandles[1]!;
    expect(second.el.isConnected).toBe(true);
    expect(mount.querySelector('[data-sc-role="livestream"]')).toBe(second.el);
    expect(mount.textContent ?? '').not.toContain('Waiting for content');

    cr.unmount();
  });

  it('livestream → placeholder → ROTATED URL re-apply mounts FRESH (never update() into detached DOM)', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestreamPayload(STREAM_A));
    const first = livestreamHandles[0]!;

    cr.renderPlaceholder(fakeScreen());

    cr.setContent(livestreamPayload(STREAM_B));

    expect(first.update).not.toHaveBeenCalled(); // no patch into off-DOM nodes
    expect(renderLivestreamToDOMMock).toHaveBeenCalledTimes(2);
    expect(renderLivestreamToDOMMock.mock.calls[1]![0]).toBe(STREAM_B);
    const second = livestreamHandles[1]!;
    expect(second.el.isConnected).toBe(true);
    expect(mount.textContent ?? '').not.toContain('Waiting for content');

    cr.unmount();
  });

  it('defense in depth: the reconcile gate refuses a DETACHED wrapper even when the handle survived', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestreamPayload(STREAM_A));
    const first = livestreamHandles[0]!;

    // Simulate any OTHER path wiping the content root out from under a live
    // handle (the class of bug the net exists for) — handle + tracked URL
    // survive, but the wrapper is detached.
    const contentRoot = mount.querySelector<HTMLElement>(
      '[data-sc-role="content-root"]',
    )!;
    contentRoot.innerHTML = '';
    expect(first.el.isConnected).toBe(false);

    // Byte-identical re-apply: without the net this is a pure skip against
    // detached DOM. With it, the gate falls through to dispose + re-mount.
    cr.setContent(livestreamPayload(STREAM_A));

    expect(first.update).not.toHaveBeenCalled();
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(renderLivestreamToDOMMock).toHaveBeenCalledTimes(2);
    const second = livestreamHandles[1]!;
    expect(second.el.isConnected).toBe(true);
    expect(contentRoot.contains(second.el)).toBe(true);

    cr.unmount();
  });
});

describe('VideoWallRenderer — apply() re-appends a detached cached root (W6b)', () => {
  function extractWall(payload: ScreenContentPayload): ResolvedVideoWall {
    if (payload.kind !== 'videowall' || !payload.videoWall) {
      throw new Error('fixture is not a videowall payload');
    }
    return payload.videoWall;
  }

  it('re-attaches the SAME cached root when a caller wiped the mount between applies (rebuild path)', () => {
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    const vwr = new VideoWallRenderer({ mount });

    vwr.apply(extractWall(wallPayload('aaa')), { w: 1920, h: 1080 });
    const root = mount.querySelector<HTMLElement>(
      '[data-sc-role="videowall-root"]',
    );
    expect(root).not.toBeNull();

    // Simulate a caller wiping the mount out from under the renderer — the
    // same detached-DOM class the playlist reconcile net guards against.
    // apply() reuses its cached root, so without the net every zone would
    // rebuild into an off-DOM tree: a black wall. The zone rect change
    // forces the FULL-REBUILD path (a same-geometry re-apply takes the
    // reconcile branch, covered below).
    mount.innerHTML = '';
    expect(root!.isConnected).toBe(false);

    vwr.apply(extractWall(wallPayload('bbb', 800)), { w: 1920, h: 1080 });
    expect(root!.isConnected).toBe(true);
    expect(root!.parentElement).toBe(mount);
    expect(
      root!.querySelector('[data-sc-role="videowall-zone"]'),
    ).not.toBeNull();

    vwr.dispose();
    mount.remove();
  });

  it('the RECONCILE branch re-appends a detached cached root too — zones survive as instances', () => {
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    const vwr = new VideoWallRenderer({ mount });

    vwr.apply(extractWall(wallPayload('aaa')), { w: 1920, h: 1080 });
    const root = mount.querySelector<HTMLElement>(
      '[data-sc-role="videowall-root"]',
    );
    const zone = root!.querySelector<HTMLElement>(
      '[data-sc-role="videowall-zone"]',
    );

    mount.innerHTML = '';
    expect(root!.isConnected).toBe(false);

    // Same geometry → reconcile branch: the net must still restore the tree.
    vwr.apply(extractWall(wallPayload('bbb')), { w: 1920, h: 1080 });
    expect(root!.isConnected).toBe(true);
    expect(root!.parentElement).toBe(mount);
    expect(
      root!.querySelector('[data-sc-role="videowall-zone"]'),
    ).toBe(zone); // the SAME zone element came back with the root

    vwr.dispose();
    mount.remove();
  });
});
