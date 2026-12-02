import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Screen } from '@vewport/shared-types';

/**
 * ContentRenderer — chrome rem-scaling + design-token guard.
 *
 * The audit flagged the player's imperative chrome DOM (mount fill,
 * no-content placeholder, OFFLINE badge, IDENTIFY overlay) for using raw
 * px + hardcoded hex with "no kiosk scaling": on a 4K wall the chrome
 * read as a tiny island because nothing scaled with the viewport.
 *
 * The fix sizes that chrome in rem (so it scales with the kiosk root
 * font-size in styles.css) and reads its colors from `--player-chrome-*`
 * design tokens. These tests lock that in: any regression back to a raw
 * px font-size or a hardcoded hex color (outside the deliberate sleep
 * true-black and the 1px hairline border) fails here.
 *
 * Two values are deliberately excluded from the rem/token rule and asserted
 * as-is:
 *   - the `sleep-black` fill is literal `#000000` (a display blank state,
 *     not a themeable chrome surface);
 *   - the offline badge's 1px hairline border keeps px per the rem-design
 *     exception.
 *
 * The renderer + animation engine are mocked per the repo convention for
 * player-engine specs.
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

const SCREEN = { name: 'Lobby Display', id: 'scr_abc123' } as unknown as Screen;

/** Match a non-zero px length anywhere in an inline-style string. */
const RAW_PX = /\b\d*\.?\d+px\b/;
/** Match a bare hex / rgb(a) color literal NOT wrapped in a var() fallback. */
const BARE_HEX = /#[0-9a-fA-F]{3,8}\b/;

/** Collect the inline `style` text of an element and all its descendants. */
function styleTextTree(root: HTMLElement | null): string[] {
  if (!root) return [];
  const out: string[] = [];
  const walk = (el: Element): void => {
    const style = el.getAttribute('style');
    if (style) out.push(style);
    for (const child of Array.from(el.children)) walk(child);
  };
  walk(root);
  return out;
}

/** True if a property value is rem-based, a var() reference, or a layout
 *  keyword/unitless value — i.e. not a raw px length. */
function isScalableValue(value: string): boolean {
  return !RAW_PX.test(value);
}

describe('ContentRenderer — chrome rem-scaling + design tokens', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-03T09:00:00'));
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
    vi.useRealTimers();
  });

  it('styles the mount fill via design tokens (no bare hex, no raw px)', () => {
    const cr = new ContentRenderer({ mount });
    const style = mount.getAttribute('style') ?? '';

    expect(style).toContain('var(--player-chrome-bg');
    expect(style).toContain('var(--player-chrome-fg');
    expect(style).toContain('var(--player-chrome-font-sans');
    // Every length is a percentage / keyword — no raw px on the fill.
    expect(RAW_PX.test(style)).toBe(false);

    cr.unmount();
  });

  it('renders the no-content placeholder with rem sizes and token colors', () => {
    const cr = new ContentRenderer({ mount });
    cr.renderPlaceholder(SCREEN);

    const card = mount
      .querySelector<HTMLElement>('[data-sc-role="content-root"]')
      ?.firstElementChild as HTMLElement | null;
    const styles = styleTextTree(card);
    expect(styles.length).toBeGreaterThan(0);

    for (const style of styles) {
      // No raw px anywhere in the placeholder chrome.
      expect(isScalableValue(style)).toBe(true);
      // Any color literal must be inside a var() fallback, never bare.
      if (BARE_HEX.test(style)) {
        expect(style).toContain('var(--player-chrome-');
      }
    }

    // The clock — the largest chrome element — is rem-sized so it grows on
    // a large wall rather than staying pinned to a fixed pixel height.
    const clock = card?.children[0] as HTMLElement | undefined;
    expect(clock?.style.fontSize).toMatch(/rem$/);

    cr.unmount();
  });

  it('paints NO offline badge — the React StatusPill is the single indicator', () => {
    // Mode 15: this renderer used to mount an absolutely-positioned OFFLINE
    // badge at top-right of `overlayRoot` from the same `offline` event that
    // drives the React StatusPill (fixed top-right, z-1000), so an offline
    // screen carried two overlapping indicators. The badge was deleted; only
    // the internal flag (which gates the next-item media prefetch) remains,
    // so toggling offline must produce no chrome DOM at all.
    const cr = new ContentRenderer({ mount });
    cr.setOffline(true);

    expect(
      mount.querySelector('[data-sc-role="offline-badge"]'),
    ).toBeNull();
    // The overlay layer stays empty — no badge, no replacement element.
    const overlay = mount.querySelector<HTMLElement>(
      '[data-sc-role="overlay-root"]',
    );
    expect(overlay).not.toBeNull();
    expect(overlay?.children.length).toBe(0);

    // Going back online is still a safe no-op.
    cr.setOffline(false);
    expect(overlay?.children.length).toBe(0);

    cr.unmount();
  });

  it('renders the IDENTIFY overlay with rem sizes and the brand token wash', () => {
    const cr = new ContentRenderer({ mount });
    cr.showIdentifyOverlay(SCREEN, 5000);

    const overlay = mount.querySelector<HTMLElement>(
      '[data-sc-role="identify-overlay"]',
    );
    expect(overlay).not.toBeNull();
    expect(overlay?.style.background).toContain(
      'var(--player-chrome-identify-bg',
    );
    expect(overlay?.style.color).toContain('var(--player-chrome-on-brand');

    const styles = styleTextTree(overlay);
    for (const style of styles) {
      expect(isScalableValue(style)).toBe(true);
      if (BARE_HEX.test(style)) {
        expect(style).toContain('var(--player-chrome-');
      }
    }

    // The screen-name label is the headline — rem-sized for the wall.
    const name = overlay?.children[1] as HTMLElement | undefined;
    expect(name?.textContent).toBe('Lobby Display');
    expect(name?.style.fontSize).toMatch(/rem$/);

    cr.unmount();
  });

  it('blanks a sleeping screen to deliberate true black (NOT a chrome token)', () => {
    const cr = new ContentRenderer({ mount });
    // The unknown-kind fallback routes through the same blankToBlack path
    // as `sleep`; cast through unknown to drive it without the full union.
    cr.setContent({ kind: 'sleep' } as unknown as Parameters<
      ContentRenderer['setContent']
    >[0]);

    const fill = mount.querySelector<HTMLElement>(
      '[data-sc-role="sleep-black"]',
    );
    expect(fill).not.toBeNull();
    // Intentionally a literal — a display blank, not a themeable surface.
    expect(fill?.style.background).toBe('rgb(0, 0, 0)');

    cr.unmount();
  });
});
