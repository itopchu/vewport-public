import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CompositionRenderHandle,
  CompositionRenderOptions,
  CompositionScreenResolution,
} from '@vewport/renderer';
import type { ResolvedComposition } from '@vewport/shared-types';
import { SCREEN_SLUG_HEADER } from '@vewport/shared-types';

/**
 * CompositionRenderer — the PLAYER ADAPTER over the shared
 * `renderCompositionToDOM`. The full composition-render implementation now
 * lives in `@vewport/renderer` (covered by
 * packages/renderer/.../render-composition.spec.ts); this class is a thin
 * pass-through that wires the player's screen-token widget auth + leveled
 * logger into the shared renderer and forwards `apply`/`replayMedia`/
 * `getPlacementCount`/`dispose` to the returned handle.
 *
 * These tests assert ONLY that adapter contract:
 *   - apply() calls renderCompositionToDOM(composition, mount, screen, options)
 *     with forceNoLoop / mountAudio / onItemMediaEnded and a
 *     getDesignRenderOptions() that resolves the player's Bearer screen token +
 *     widgets API base URL;
 *   - replayMedia() / dispose() forward to the handle.
 */

const handleApply = vi.fn();
const handleReplayMedia = vi.fn();
const handleGetPlacementCount = vi.fn(() => 3);
const handleDispose = vi.fn();
// Typed with the real renderCompositionToDOM signature so `.mock.calls[i]` is a
// 4-tuple (composition, mount, screen, options) the assertions can index.
const renderCompositionToDOM = vi.fn(
  (
    _composition: ResolvedComposition,
    _mount: HTMLElement,
    _screen: CompositionScreenResolution,
    _options: CompositionRenderOptions,
  ): CompositionRenderHandle => ({
    apply: handleApply,
    replayMedia: handleReplayMedia,
    getPlacementCount: handleGetPlacementCount,
    dispose: handleDispose,
  }),
);

vi.mock('@vewport/renderer', () => ({
  renderCompositionToDOM: (
    composition: ResolvedComposition,
    mount: HTMLElement,
    screen: CompositionScreenResolution,
    options: CompositionRenderOptions,
  ) => renderCompositionToDOM(composition, mount, screen, options),
}));

// The widget-auth options the adapter builds read the player's stored screen
// token + claimed screen slug + kiosk env. Stub all so the resolved options
// are deterministic.
let storedToken: string | null = 'screen-token-123';
let storedSlug: string | null = 'lobby-1-ABCD';
vi.mock('../../utils/storage', () => ({
  getStoredToken: (): string | null => storedToken,
  getEffectiveScreenSlug: (): string | null => storedSlug,
}));
vi.mock('../../utils/env', () => ({ env: { apiUrl: 'http://localhost/v1' } }));
vi.mock('../../utils/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { CompositionRenderer } from '../CompositionRenderer';

const SCREEN = { width: 1920, height: 1080 };

function composition(): ResolvedComposition {
  return {
    id: 'c1',
    name: 'C1',
    canvasW: 1920,
    canvasH: 1080,
    backgroundColor: null,
    audioTrack: null,
    placements: [],
  };
}

/** The options object the adapter passes as renderCompositionToDOM's 4th arg. */
function capturedOptions(callIndex = 0): CompositionRenderOptions {
  return renderCompositionToDOM.mock.calls[callIndex]![3];
}

describe('CompositionRenderer (player adapter)', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    storedToken = 'screen-token-123';
    storedSlug = 'lobby-1-ABCD';
    mount = document.createElement('div');
    document.body.appendChild(mount);
    renderCompositionToDOM.mockClear();
    handleApply.mockClear();
    handleReplayMedia.mockClear();
    handleGetPlacementCount.mockClear();
    handleDispose.mockClear();
  });

  afterEach(() => {
    mount.remove();
    vi.clearAllMocks();
  });

  it('apply() delegates to renderCompositionToDOM with (composition, mount, screen, options)', () => {
    const onItemMediaEnded = vi.fn();
    const renderer = new CompositionRenderer({
      mount,
      forceNoLoop: true,
      onItemMediaEnded,
    });
    const comp = composition();

    renderer.apply(comp, SCREEN);

    expect(renderCompositionToDOM).toHaveBeenCalledTimes(1);
    const call = renderCompositionToDOM.mock.calls[0]!;
    expect(call[0]).toBe(comp);
    expect(call[1]).toBe(mount);
    expect(call[2]).toBe(SCREEN);

    const options = call[3];
    expect(options.forceNoLoop).toBe(true);
    expect(options.mountAudio).toBe(true);
    expect(options.onItemMediaEnded).toBe(onItemMediaEnded);
  });

  it('getDesignRenderOptions() resolves the Bearer screen token + slug header + player-scoped widgets base URL', () => {
    const renderer = new CompositionRenderer({ mount });
    renderer.apply(composition(), SCREEN);

    const designOptions = capturedOptions().getDesignRenderOptions!();
    // Bearer screen token PLUS the X-Screen-Slug binding, so the player-scoped
    // /v1/player/widgets/data ScreenTokenGuard runs its slug binding.
    expect(designOptions.getAuthHeaders!()).toEqual({
      Authorization: 'Bearer screen-token-123',
      [SCREEN_SLUG_HEADER]: 'lobby-1-ABCD',
    });
    // Player targets the screen-token route group (/v1/player/widgets/data/*),
    // NOT the user-JWT /v1/widgets/data/* which 401s a device token.
    expect(designOptions.widgetsApiBaseUrl).toBe('http://localhost/v1/player');
  });

  it('getDesignRenderOptions() omits the slug header when no claimed slug is available', () => {
    storedSlug = null;
    const renderer = new CompositionRenderer({ mount });
    renderer.apply(composition(), SCREEN);

    expect(capturedOptions().getDesignRenderOptions!().getAuthHeaders!()).toEqual({
      Authorization: 'Bearer screen-token-123',
    });
  });

  it('getDesignRenderOptions() yields no auth header when there is no stored token', () => {
    storedToken = null;
    const renderer = new CompositionRenderer({ mount });
    renderer.apply(composition(), SCREEN);

    expect(
      capturedOptions().getDesignRenderOptions!().getAuthHeaders!(),
    ).toEqual({});
  });

  it('defaults forceNoLoop to false and omits onItemMediaEnded when not supplied', () => {
    const renderer = new CompositionRenderer({ mount });
    renderer.apply(composition(), SCREEN);

    const options = capturedOptions();
    expect(options.forceNoLoop).toBe(false);
    expect(options.onItemMediaEnded).toBeUndefined();
  });

  it('caller getRenderOptions() override merges on top of the widget auth defaults', () => {
    const renderer = new CompositionRenderer({
      mount,
      getRenderOptions: () => ({ widgetsApiBaseUrl: 'http://override/v2' }),
    });
    renderer.apply(composition(), SCREEN);

    const designOptions = capturedOptions().getDesignRenderOptions!();
    // Override wins for the field it sets…
    expect(designOptions.widgetsApiBaseUrl).toBe('http://override/v2');
    // …but the widget auth default it did not set is preserved (Bearer + slug).
    expect(designOptions.getAuthHeaders!()).toEqual({
      Authorization: 'Bearer screen-token-123',
      [SCREEN_SLUG_HEADER]: 'lobby-1-ABCD',
    });
  });

  it('a second apply() re-uses the lazily-created handle (no second render call)', () => {
    const renderer = new CompositionRenderer({ mount });
    const comp = composition();
    renderer.apply(comp, SCREEN);
    expect(renderCompositionToDOM).toHaveBeenCalledTimes(1);

    const next = { ...comp, id: 'c2' };
    renderer.apply(next, SCREEN);
    // The shared renderer is created once; re-apply forwards to handle.apply.
    expect(renderCompositionToDOM).toHaveBeenCalledTimes(1);
    expect(handleApply).toHaveBeenCalledTimes(1);
    expect(handleApply).toHaveBeenCalledWith(next, SCREEN);
  });

  it('getPlacementCount() / replayMedia() / dispose() forward to the handle', () => {
    const renderer = new CompositionRenderer({ mount });
    renderer.apply(composition(), SCREEN);

    expect(renderer.getPlacementCount()).toBe(3);
    expect(handleGetPlacementCount).toHaveBeenCalled();

    renderer.replayMedia();
    expect(handleReplayMedia).toHaveBeenCalledTimes(1);

    renderer.dispose();
    expect(handleDispose).toHaveBeenCalledTimes(1);
  });

  it('is inert after dispose() — apply/replayMedia are no-ops', () => {
    const renderer = new CompositionRenderer({ mount });
    renderer.apply(composition(), SCREEN);
    renderer.dispose();
    renderCompositionToDOM.mockClear();
    handleApply.mockClear();
    handleReplayMedia.mockClear();

    renderer.apply(composition(), SCREEN);
    renderer.replayMedia();
    expect(renderCompositionToDOM).not.toHaveBeenCalled();
    expect(handleApply).not.toHaveBeenCalled();
    expect(handleReplayMedia).not.toHaveBeenCalled();
  });
});
