import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Screen, ScreenContentPayload } from '@vewport/shared-types';

/**
 * ContentRenderer — no-content placeholder.
 *
 * The placeholder shows a live clock so an idle screen reads as
 * intentionally on rather than frozen. These tests assert it renders the
 * clock + screen name and — critically — that the 1s tick interval never
 * leaks: it is cleared on `unmount` and self-cancels when real content
 * replaces the placeholder DOM.
 */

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
  renderLivestreamToDOM: vi.fn((_url: string, mount: HTMLElement) => ({
    el: mount,
    dispose: vi.fn(),
  })),
}));

vi.mock('@vewport/animation-engine', () => ({
  AnimationCategory: {},
  playAnimation: vi.fn(),
  playDesignAnimations: vi.fn(),
  playEmphasisLoop: vi.fn(() => ({ kill: vi.fn() })),
}));

// Imported after the mocks are registered.
import { ContentRenderer } from '../ContentRenderer';

const SCREEN = { name: 'Lobby Display' } as unknown as Screen;

function design(): ScreenContentPayload {
  return {
    kind: 'design',
    design: { id: 'd1' } as never,
    designId: 'd1',
    designName: 'D1',
    assignedAt: '2026-05-21T00:00:00.000Z',
    reason: 'assigned',
  };
}

/** The clock is the first child of the placeholder card. */
function clockEl(mount: HTMLElement): HTMLElement | null {
  const card = mount
    .querySelector('[data-sc-role="content-root"]')
    ?.firstElementChild;
  return (card?.children[0] as HTMLElement | undefined) ?? null;
}

describe('ContentRenderer — no-content placeholder', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-21T14:32:10'));
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
    vi.useRealTimers();
  });

  it('renders a clock, the screen name, and the waiting message', () => {
    const cr = new ContentRenderer({ mount });
    cr.renderPlaceholder(SCREEN);

    const text = mount.textContent ?? '';
    expect(text).toContain('Lobby Display');
    expect(text).toContain('Waiting for content');

    const clock = clockEl(mount);
    expect(clock).not.toBeNull();
    // The clock shows a real time string (locale-formatted, so just
    // assert it carries digits rather than pinning an exact format).
    expect(clock?.textContent ?? '').toMatch(/\d/);

    cr.unmount();
  });

  it('ticks the clock as time advances', () => {
    const cr = new ContentRenderer({ mount });
    cr.renderPlaceholder(SCREEN);
    const before = clockEl(mount)?.textContent ?? '';

    // Cross a minute boundary — the HH:MM text must change.
    vi.setSystemTime(new Date('2026-05-21T14:33:10'));
    vi.advanceTimersByTime(1000);

    expect(clockEl(mount)?.textContent ?? '').not.toBe(before);
    cr.unmount();
  });

  it('stops the clock interval on unmount (no leak)', () => {
    const cr = new ContentRenderer({ mount });
    cr.renderPlaceholder(SCREEN);
    const clock = clockEl(mount);
    expect(clock).not.toBeNull();

    cr.unmount();
    const frozen = clock?.textContent ?? '';

    // A still-running interval would keep repainting the node.
    vi.setSystemTime(new Date('2026-05-21T15:40:00'));
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(clock?.textContent ?? '').toBe(frozen);
  });

  it('self-cancels the clock interval when content replaces the placeholder', () => {
    const cr = new ContentRenderer({ mount });
    cr.renderPlaceholder(SCREEN);
    const clock = clockEl(mount);
    expect(clock).not.toBeNull();

    // Real content arrives — setContent clears contentRoot directly,
    // detaching the clock node without routing through renderPlaceholder.
    cr.setContent(design());
    expect(clock?.isConnected).toBe(false);

    // The next tick detects the detached node and cancels itself.
    vi.advanceTimersByTime(1000);
    const frozen = clock?.textContent ?? '';
    vi.setSystemTime(new Date('2026-05-21T16:00:00'));
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(clock?.textContent ?? '').toBe(frozen);

    cr.unmount();
  });
});
