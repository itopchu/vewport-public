import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenContentPayload } from '@vewport/shared-types';

/**
 * Livestream vertical (2026-05-18) — ContentRenderer livestream branch.
 *
 * The renderer is mocked (repo convention for player engine specs): these
 * tests assert ContentRenderer's *routing* — that a `kind:'livestream'`
 * payload hands the URL to `renderLivestreamToDOM`, fires the transition
 * with `{ kind:'livestream' }`, and tears the livestream handle down when
 * the program switches to another content kind. The renderer's own
 * HLS-vs-iframe behaviour is covered by render-livestream.spec.ts.
 */

const { renderLivestreamToDOM, livestreamDispose, livestreamUpdate } =
  vi.hoisted(() => {
    const livestreamDispose = vi.fn();
    const livestreamUpdate = vi.fn((_url: string): boolean => true);
    const renderLivestreamToDOM = vi.fn((_url: string, mount: HTMLElement) => {
      const el = document.createElement('div');
      el.dataset['scRole'] = 'livestream';
      mount.appendChild(el);
      return { el, update: livestreamUpdate, dispose: livestreamDispose };
    });
    return { renderLivestreamToDOM, livestreamDispose, livestreamUpdate };
  });

vi.mock('@vewport/renderer', () => ({
  // CompositionRenderer now delegates to the shared renderCompositionToDOM.
  // Inert handle that still appends/removes a composition-root so the runner's
  // layer lifecycle is exercised without real placement rendering.
  renderCompositionToDOM: vi.fn((_composition, mount) => {
    const root = document.createElement('div');
    root.dataset['scRole'] = 'composition-root';
    mount.appendChild(root);
    return {
      apply: vi.fn(),
      replayMedia: vi.fn(),
      getPlacementCount: vi.fn(() => 0),
      dispose: vi.fn(() => {
        if (root.parentNode) root.parentNode.removeChild(root);
      }),
    };
  }),
  ensureFontsReady: vi.fn(() => Promise.resolve()),
  renderDesignToDOM: vi.fn(() => ({
    stage: document.createElement('div'),
    dispose: vi.fn(),
    update: vi.fn(),
    getElementById: vi.fn(() => null),
  })),
  runTransition: vi.fn(() => Promise.resolve()),
  renderLivestreamToDOM,
}));

// The animation-engine dist is unresolvable under vitest in this env
// (re-exports @vewport/shared-types from dist); ContentRenderer pulls
// it transitively via AnimationRunner/DesignRenderer. Mock the named
// exports those modules consume — none are exercised by the livestream
// routing under test.
vi.mock('@vewport/animation-engine', () => ({
  AnimationCategory: {},
  playAnimation: vi.fn(),
  playDesignAnimations: vi.fn(),
  playEmphasisLoop: vi.fn(() => ({ kill: vi.fn() })),
}));

// Imported after the mock is registered.
import { ContentRenderer } from '../ContentRenderer';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

function livestream(
  url: string | null,
  withSound?: boolean,
): ScreenContentPayload {
  return {
    kind: 'livestream',
    url,
    ...(withSound !== undefined ? { withSound } : {}),
    assignedAt: '2026-05-18T00:00:00.000Z',
    reason: url === null ? 'unassigned' : 'assigned',
  };
}

function design(): ScreenContentPayload {
  return {
    kind: 'design',
    design: { id: 'd1' } as never,
    designId: 'd1',
    designName: 'D1',
    assignedAt: '2026-05-18T00:00:00.000Z',
    reason: 'assigned',
  };
}

describe('ContentRenderer — livestream branch', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    renderLivestreamToDOM.mockClear();
    livestreamDispose.mockClear();
    livestreamUpdate.mockClear();
    livestreamUpdate.mockImplementation(() => true);
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('routes a livestream URL into renderLivestreamToDOM and emits the transition', () => {
    const onContentChanged = vi.fn();
    const cr = new ContentRenderer({
      mount,
      screenId: 's1',
      onContentChanged,
    });

    cr.setContent(livestream('https://cdn.example/live/master.m3u8'));

    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(1);
    expect(renderLivestreamToDOM.mock.calls[0]?.[0]).toBe(
      'https://cdn.example/live/master.m3u8',
    );
    expect(mount.querySelector('[data-sc-role="livestream"]')).not.toBeNull();
    expect(onContentChanged).toHaveBeenCalledTimes(1);
    expect(onContentChanged.mock.calls[0]?.[1]).toEqual({
      kind: 'livestream',
    });
    expect(cr.getLastContent()?.kind).toBe('livestream');
  });

  it('does not mount anything for a null livestream URL (cleared)', () => {
    const cr = new ContentRenderer({ mount });
    cr.setContent(livestream(null));
    expect(renderLivestreamToDOM).not.toHaveBeenCalled();
    expect(mount.querySelector('[data-sc-role="livestream"]')).toBeNull();
  });

  it('disposes the livestream when the program switches to a design', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestream('https://youtu.be/abc'));
    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(1);

    cr.setContent(design());
    await flush();

    expect(livestreamDispose).toHaveBeenCalledTimes(1);
  });

  it('disposes the livestream on unmount', () => {
    const cr = new ContentRenderer({ mount });
    cr.setContent(livestream('https://example.com/board'));
    cr.unmount();
    expect(livestreamDispose).toHaveBeenCalledTimes(1);
  });
});

/**
 * Sprint 4.3 follow-up — in-place livestream URL rotation. A re-apply of
 * the SAME stream (identical once the rotating presign/capability params
 * are normalized out) must never tear the mounted transport down: byte-
 * identical payloads are a pure skip, rotated URLs go through the handle's
 * new `update()` seam, and only a declined update / withSound change /
 * genuinely different source re-mounts fresh.
 */
describe('ContentRenderer — livestream reconcile (in-place URL rotation)', () => {
  const ROTATED_A = 'https://s3.example.com/live/lobby.m3u8?X-Amz-Signature=aaa';
  const ROTATED_B = 'https://s3.example.com/live/lobby.m3u8?X-Amz-Signature=bbb';

  let mount: HTMLElement;

  beforeEach(() => {
    renderLivestreamToDOM.mockClear();
    livestreamDispose.mockClear();
    livestreamUpdate.mockClear();
    livestreamUpdate.mockImplementation(() => true);
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('a byte-identical re-apply is a pure skip — no update, no dispose, transition still emitted', () => {
    const onContentChanged = vi.fn();
    const cr = new ContentRenderer({ mount, screenId: 's1', onContentChanged });
    cr.setContent(livestream(ROTATED_A));
    cr.setContent(livestream(ROTATED_A));

    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(1);
    expect(livestreamUpdate).not.toHaveBeenCalled();
    expect(livestreamDispose).not.toHaveBeenCalled();
    // Analytics parity with the design arm: every reconcile apply emits.
    expect(onContentChanged).toHaveBeenCalledTimes(2);
    expect(onContentChanged.mock.calls[1]?.[1]).toEqual({ kind: 'livestream' });

    cr.unmount();
  });

  it('a rotated presign patches in place via handle.update() with the fresh URL', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestream(ROTATED_A));
    cr.setContent(livestream(ROTATED_B));

    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(1); // no re-mount
    expect(livestreamDispose).not.toHaveBeenCalled();
    expect(livestreamUpdate).toHaveBeenCalledTimes(1);
    expect(livestreamUpdate.mock.calls[0]?.[0]).toBe(ROTATED_B);

    // The rotated URL is now the tracked one: re-applying the same bytes
    // is again a pure skip (no repeated update churn between rotations).
    cr.setContent(livestream(ROTATED_B));
    expect(livestreamUpdate).toHaveBeenCalledTimes(1);

    cr.unmount();
  });

  it('a declined update() (transport flip) falls back to a full dispose + re-mount', () => {
    livestreamUpdate.mockImplementation(() => false);
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestream(ROTATED_A));
    cr.setContent(livestream(ROTATED_B));

    expect(livestreamUpdate).toHaveBeenCalledTimes(1);
    expect(livestreamDispose).toHaveBeenCalledTimes(1);
    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(2);
    expect(renderLivestreamToDOM.mock.calls[1]?.[0]).toBe(ROTATED_B);

    cr.unmount();
  });

  it('a withSound change re-mounts fresh (the flag shapes the <video> construction)', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestream(ROTATED_A));
    cr.setContent(livestream(ROTATED_A, true));

    expect(livestreamUpdate).not.toHaveBeenCalled();
    expect(livestreamDispose).toHaveBeenCalledTimes(1);
    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(2);

    cr.unmount();
  });

  it('a null URL still clears a mounted livestream (no reconcile short-circuit)', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(livestream(ROTATED_A));
    cr.setContent(livestream(null));

    expect(livestreamUpdate).not.toHaveBeenCalled();
    expect(livestreamDispose).toHaveBeenCalledTimes(1);
    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(1);

    cr.unmount();
  });
});
