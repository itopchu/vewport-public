import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ScreenOrientation, ScreenStatus, type Screen } from '@vewport/shared-types';

/**
 * RTL coverage for the Display settings card — `/screens/<slug>/settings/display`.
 *
 * Inherits the two suites that used to live in the screen-detail page test and
 * could no longer run there once Settings stopped being a tab on that page:
 *
 *   S2 — the ratio picker is a radiogroup of true-proportion cards.
 *   W1 — Force fullscreen (auto) renders inside the display section and saves
 *        through the dirty-fields gate.
 *
 * The assertions are carried over unchanged; only the mounting changed (the
 * card renders directly instead of via a tab click). One assertion is NEW: a
 * width-only edit must not leak a field this card does not own — that is the
 * whole point of splitting one eight-field form into three narrow ones.
 */

const CATALOG: Record<string, string> = {
  'screens.detail.orientation.landscape': 'Landscape',
  'screens.detail.orientation.portrait': 'Portrait',
  'screens.detail.settings.sections.display': 'Display & orientation',
  'screens.detail.settings.display.description': 'How the paired player renders.',
  'screens.detail.settings.display.ratioLabel': 'Aspect ratio',
  'screens.detail.settings.display.ratioPresetLandscape169': 'Landscape · TV / monitor',
  'screens.detail.settings.display.ratioPresetLandscape219': 'Landscape · ultrawide',
  'screens.detail.settings.display.ratioPresetLandscape43': 'Landscape · classic',
  'screens.detail.settings.display.ratioPresetSquare': 'Square',
  'screens.detail.settings.display.ratioPresetPortrait916': 'Portrait · vertical',
  'screens.detail.settings.display.ratioPresetPortrait34': 'Portrait · kiosk',
  'screens.detail.settings.display.ratioPresetCustom': 'Custom',
  'screens.detail.settings.display.ratioPresetCustomHint': 'Set width and height manually',
  'screens.detail.settings.field.orientation.label': 'Orientation',
  'screens.detail.settings.field.orientation.presetHint': 'Follows the selected aspect ratio.',
  'screens.detail.settings.field.width.label': 'Width (px)',
  'screens.detail.settings.field.height.label': 'Height (px)',
  'screens.detail.settings.field.forceFullscreen.label': 'Force fullscreen (auto)',
  'screens.detail.settings.field.forceFullscreen.hint':
    'The paired player enters fullscreen on the first tap, click, or keypress and re-enters whenever fullscreen is lost. Browsers require a user gesture, so the player waits for one.',
  'screens.detail.action.saveChanges': 'Save changes',
  'screens.detail.action.saving': 'Saving…',
};

// Namespace is `screens`, keys are `detail.*` — matching the card. A drift here
// would fall through to the literal `ns.key` below instead of throwing, so the
// text assertions would fail with a confusing message rather than a clear one.
vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => {
    const t = (key: string, vars?: Record<string, string | number>): string => {
      const raw = CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
      if (!vars) return raw;
      return raw.replace(/\{(\w+)\}/g, (_m, name: string) =>
        vars[name] !== undefined ? String(vars[name]) : '',
      );
    };
    t.rich = (key: string): string => t(key);
    return t;
  },
  useLocale: (): string => 'en',
}));

const h = vi.hoisted(() => ({
  screen: null as unknown,
  upsertScreen: vi.fn(),
  updateScreen: vi.fn(),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@/stores/screensStore', () => ({
  useScreensStore: { getState: () => ({ upsertScreen: h.upsertScreen }) },
}));

vi.mock('@/lib/screens-api', () => ({
  updateScreen: (...args: unknown[]) => h.updateScreen(...args),
}));

vi.mock('@/components/screens/ScreenDetailProvider', () => ({
  useScreenDetail: () => ({
    screen: h.screen,
    orgSlug: 'acme',
    refreshScreen: vi.fn(),
    openRegenerate: vi.fn(),
    onDelete: vi.fn(),
    deleteArmed: false,
    deleting: false,
  }),
}));

import { ScreenDisplaySettingsCard } from '../ScreenDisplaySettingsCard';

function screenFixture(overrides: Partial<Screen> = {}): Screen {
  return {
    id: 'screen-uuid-1',
    organizationId: 'org-uuid-1',
    name: 'Lobby Screen',
    slug: 'lobby-screen-a7k3',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    enabled: true,
    isSample: false,
    locked: true,
    lastSeenAt: '2026-07-05T12:00:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: 'pl-1',
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-04-20T12:00:00.000Z',
    updatedAt: '2026-04-24T09:58:00.000Z',
    ...overrides,
  };
}

describe('ScreenDisplaySettingsCard — ratio preset radiogroup (S2)', () => {
  beforeEach(() => {
    h.screen = screenFixture();
    h.updateScreen.mockReset().mockImplementation(async () => h.screen);
    h.upsertScreen.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders a radiogroup of 7 radios with the detected preset checked', () => {
    const view = render(<ScreenDisplaySettingsCard />);

    const group = view.getByRole('radiogroup', { name: 'Aspect ratio' });
    expect(group).toBeTruthy();
    const radios = view.getAllByRole('radio');
    expect(radios).toHaveLength(7);

    // 1920×1080 landscape → 16:9 detected.
    const active = view.getByTestId('aspect-preset-16x9');
    expect(active.getAttribute('aria-checked')).toBe('true');
    expect(active.getAttribute('tabindex')).toBe('0');
    // Exactly one checked; the rest are roving tabindex -1.
    expect(radios.filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    expect(view.getByTestId('aspect-preset-9x16').getAttribute('tabindex')).toBe('-1');

    // Two-line label: numerals + descriptor, no truncation classes.
    expect(active.textContent).toContain('16:9');
    expect(active.textContent).toContain('Landscape · TV / monitor');
  });

  it('applies a REAL aspect-ratio with exactly one fixed dimension per card', () => {
    const view = render(<ScreenDisplaySettingsCard />);

    // Landscape: height fixed, width derives from aspect-ratio.
    const wide = view.getByTestId('aspect-preset-thumb-16x9') as HTMLElement;
    expect(wide.style.aspectRatio).toBe('16 / 9');
    expect(wide.className).toContain('h-6');
    expect(wide.className).not.toMatch(/\bw-\d/);

    const ultra = view.getByTestId('aspect-preset-thumb-21x9') as HTMLElement;
    expect(ultra.style.aspectRatio).toBe('21 / 9');

    // Portrait: width fixed, height derives from aspect-ratio.
    const tall = view.getByTestId('aspect-preset-thumb-9x16') as HTMLElement;
    expect(tall.style.aspectRatio).toBe('9 / 16');
    expect(tall.className).toContain('w-4');
    expect(tall.className).not.toMatch(/\bh-\d/);
  });

  it('moves selection with arrow keys (radiogroup keyboard model)', () => {
    const view = render(<ScreenDisplaySettingsCard />);

    const active = view.getByTestId('aspect-preset-16x9');
    fireEvent.keyDown(active, { key: 'ArrowRight' });
    expect(view.getByTestId('aspect-preset-21x9').getAttribute('aria-checked')).toBe('true');
    expect(view.getByTestId('aspect-preset-16x9').getAttribute('aria-checked')).toBe('false');

    // Wraps backwards from the first card to custom.
    fireEvent.keyDown(view.getByTestId('aspect-preset-21x9'), { key: 'ArrowLeft' });
    fireEvent.keyDown(view.getByTestId('aspect-preset-16x9'), { key: 'ArrowUp' });
    expect(view.getByTestId('aspect-preset-custom').getAttribute('aria-checked')).toBe('true');
  });

  it('orientation is read-only under a preset and editable (with height) under Custom', () => {
    const view = render(<ScreenDisplaySettingsCard />);

    // Preset active → read-only text, no select; height auto-derived.
    expect(view.getByTestId('screen-orientation-readonly').textContent).toBe('Landscape');
    expect(view.queryByTestId('screen-orientation-select')).toBeNull();
    const height = view.getByLabelText('Height (px)') as HTMLInputElement;
    expect(height.disabled).toBe(true);

    // Custom → orientation select returns and height unlocks.
    fireEvent.click(view.getByTestId('aspect-preset-custom'));
    expect(view.getByTestId('screen-orientation-select')).toBeTruthy();
    expect(view.queryByTestId('screen-orientation-readonly')).toBeNull();
    expect((view.getByLabelText('Height (px)') as HTMLInputElement).disabled).toBe(false);
  });
});

describe('ScreenDisplaySettingsCard — Force fullscreen (auto) setting (W1)', () => {
  beforeEach(() => {
    h.screen = screenFixture();
    h.updateScreen.mockReset().mockImplementation(async () => h.screen);
    h.upsertScreen.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the labelled switch OFF by default in Display & orientation', () => {
    const view = render(<ScreenDisplaySettingsCard />);

    // Containment, not mere presence: force-fullscreen is a display behaviour
    // and must stay inside the display section. Routing it to another section
    // (or another sub-page) would keep both testids alive while breaking the
    // grouping operators rely on.
    const section = view.getByTestId('settings-section-display');
    const toggle = view.getByTestId('screen-force-fullscreen-switch');
    expect(section.contains(toggle)).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    // Labelled row: label + gesture-requirement hint.
    expect(view.getByText('Force fullscreen (auto)')).toBeTruthy();
    expect(view.getByText(/Browsers require a user gesture/)).toBeTruthy();
  });

  it('reflects a screen that already has the setting on', () => {
    h.screen = screenFixture({ forceFullscreen: true });
    const view = render(<ScreenDisplaySettingsCard />);

    expect(
      view.getByTestId('screen-force-fullscreen-switch').getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('toggling dirties the form and Save PATCHes { forceFullscreen: true } only', async () => {
    const view = render(<ScreenDisplaySettingsCard />);

    const save = view.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    const toggle = view.getByTestId('screen-force-fullscreen-switch');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(save.disabled).toBe(false);

    fireEvent.submit(save.closest('form') as HTMLFormElement);

    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalledWith('screen-uuid-1', {
        forceFullscreen: true,
      });
    });
    await waitFor(() => {
      expect(h.upsertScreen).toHaveBeenCalled();
    });
  });

  it('a width edit sends only the resolution pair — never a field this card does not own', async () => {
    // The split's core guarantee: the narrowed `DisplayValues` type means a
    // save from this page physically cannot carry `name` or `slug`, which the
    // pre-split single eight-field form would happily have re-sent.
    const view = render(<ScreenDisplaySettingsCard />);

    const width = view.getByLabelText('Width (px)') as HTMLInputElement;
    fireEvent.change(width, { target: { value: '1280' } });

    fireEvent.submit(
      (view.getByRole('button', { name: 'Save changes' }).closest('form')) as HTMLFormElement,
    );

    await waitFor(() => {
      expect(h.updateScreen).toHaveBeenCalled();
    });
    const [, payload] = h.updateScreen.mock.calls[0] as [string, Record<string, unknown>];
    // The 16:9 preset is active, so the hook rewrites height alongside width.
    expect(payload.resolutionW).toBe(1280);
    expect(payload.resolutionH).toBe(720);
    expect(payload).not.toHaveProperty('name');
    expect(payload).not.toHaveProperty('slug');
    expect(payload).not.toHaveProperty('forceFullscreen');
  });
});
