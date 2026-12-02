import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  CLOCK_DEFAULT_CONFIG,
  ElementType,
  isWidgetKind,
  WIDGET_DESCRIPTORS,
  WIDGET_KINDS,
} from '@vewport/shared-types';
import type { Composition } from '@vewport/shared-types';

// ── Mocks ──────────────────────────────────────────────────────────
// next-intl: echo "<ns>.<key>" so assertions can target stable keys. The
// translator also carries `has()`, mirroring next-intl v4: only the four
// widget keys that exist in messages today report present, so the panel's
// descriptor-name fallback path is exercised for the other widgets.
const EXISTING_WIDGET_KEYS = [
  'widget.clock',
  'widget.weather',
  'widget.rss',
  'widget.qr',
];
vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => {
    const t = (key: string, vars?: Record<string, string | number>): string => {
      const base = `${ns}.${key}`;
      if (!vars) return base;
      const parts = Object.entries(vars)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(',');
      return `${base}(${parts})`;
    };
    return Object.assign(t, {
      has: (key: string): boolean => EXISTING_WIDGET_KEYS.includes(key),
    });
  },
  useLocale: (): string => 'en',
}));

// Library data sources — the designs/media tabs are out of scope here; the
// mounted default tab ('designs') just needs a resolving list call.
vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/lib/designs-api', () => ({
  listDesigns: (): Promise<{ data: never[] }> => Promise.resolve({ data: [] }),
}));
vi.mock('@/lib/media-api', () => ({
  listMedia: (): Promise<{ data: never[] }> => Promise.resolve({ data: [] }),
  addStream: vi.fn(),
}));
vi.mock('@/lib/admin-api', () => ({
  listAdminDesigns: (): Promise<{ data: never[] }> =>
    Promise.resolve({ data: [] }),
  listAdminOrgMediaAssets: (): Promise<{ data: never[] }> =>
    Promise.resolve({ data: [] }),
}));

// eslint-disable-next-line import/first
import { useCompositionEditorStore } from '@/stores/compositionEditorStore';
// eslint-disable-next-line import/first
import { CompositionLibraryPanel } from '../CompositionLibraryPanel';
// eslint-disable-next-line import/first
import * as mediaApi from '@/lib/media-api';

const addStreamMock = mediaApi.addStream as unknown as ReturnType<typeof vi.fn>;

// The REAL editor store is used (no mock): these tests pin the full add
// path — tile click → PlacementContent → store placement — because the
// regression was exactly in that written shape (bare 'clock' + `{}`).
const COMP = {
  id: 'comp-1',
  name: 'Widget test comp',
  canvasW: 1920,
  canvasH: 1080,
  backgroundColor: null,
  audioTrack: null,
  placements: [],
} as unknown as Composition;

function openWidgetsTab(): void {
  render(<CompositionLibraryPanel />);
  fireEvent.click(screen.getByTestId('library-tab-widgets'));
}

beforeEach(() => {
  useCompositionEditorStore.getState().reset();
  useCompositionEditorStore.getState().load(COMP);
});

afterEach(() => {
  cleanup();
});

describe('CompositionLibraryPanel — widgets tab', () => {
  it('renders one tile per WIDGET_KINDS entry (the full shared-types registry)', () => {
    openWidgetsTab();
    // Registry-driven: every kind gets a tile, and the count tracks the
    // registry so a newly added widget appears without touching this panel.
    expect(WIDGET_KINDS.length).toBeGreaterThanOrEqual(15);
    for (const kind of WIDGET_KINDS) {
      expect(screen.getByTestId(`library-widget-${kind}`)).toBeTruthy();
    }
  });

  it('labels tiles via i18n when the key exists, else the descriptor name', () => {
    openWidgetsTab();
    // Existing key → translated (mock echoes the key path).
    expect(
      screen
        .getByTestId(`library-widget-${ElementType.WIDGET_CLOCK}`)
        .textContent,
    ).toContain('compositions.editor.library.widget.clock');
    // No key yet → English descriptor name fallback.
    expect(
      screen
        .getByTestId(`library-widget-${ElementType.WIDGET_MENU}`)
        .textContent,
    ).toContain(WIDGET_DESCRIPTORS[ElementType.WIDGET_MENU].name);
  });

  it('REGRESSION: adds the ElementType widgetType + non-empty default config (not bare "clock" + {})', () => {
    openWidgetsTab();
    fireEvent.click(
      screen.getByTestId(`library-widget-${ElementType.WIDGET_CLOCK}`),
    );

    const placements = useCompositionEditorStore.getState().placements;
    expect(placements).toHaveLength(1);
    const content = placements[0]!.content;
    expect(content.kind).toBe('widget');
    if (content.kind !== 'widget') throw new Error('expected widget content');
    // The renderer's composition dispatch gates on isWidgetKind(widgetType)
    // — the ElementType value 'widget_clock', never the bare 'clock'.
    expect(content.widgetType).toBe(ElementType.WIDGET_CLOCK);
    expect(content.widgetType).toBe('widget_clock');
    expect(isWidgetKind(content.widgetType)).toBe(true);
    // Non-empty default config, equal to (but not aliasing) the registry's.
    expect(content.config).toEqual({ ...CLOCK_DEFAULT_CONFIG });
    expect(Object.keys(content.config).length).toBeGreaterThan(0);
    expect(content.config).not.toBe(CLOCK_DEFAULT_CONFIG);
  });

  it('every widget kind adds a placement the composition renderer will mount', () => {
    openWidgetsTab();
    for (const kind of WIDGET_KINDS) {
      fireEvent.click(screen.getByTestId(`library-widget-${kind}`));
    }

    const placements = useCompositionEditorStore.getState().placements;
    expect(placements).toHaveLength(WIDGET_KINDS.length);
    placements.forEach((placement, i) => {
      const kind = WIDGET_KINDS[i]!;
      const content = placement.content;
      expect(content.kind).toBe('widget');
      if (content.kind !== 'widget') throw new Error('expected widget content');
      expect(content.widgetType).toBe(kind);
      // The exact guard render-composition.ts applies before mounting.
      expect(isWidgetKind(content.widgetType)).toBe(true);
      expect(Object.keys(content.config).length).toBeGreaterThan(0);
      expect(content.config).toEqual({
        ...WIDGET_DESCRIPTORS[kind].defaultConfig,
      });
    });
  });

  it('sizes a fresh widget placement to its descriptor box, centred', () => {
    openWidgetsTab();
    fireEvent.click(
      screen.getByTestId(`library-widget-${ElementType.WIDGET_CLOCK}`),
    );

    const placement = useCompositionEditorStore.getState().placements[0]!;
    const box = WIDGET_DESCRIPTORS[ElementType.WIDGET_CLOCK];
    expect(placement.transform.w).toBe(box.width);
    expect(placement.transform.h).toBe(box.height);
    expect(placement.transform.x).toBe(Math.round((1920 - box.width) / 2));
    expect(placement.transform.y).toBe(Math.round((1080 - box.height) / 2));
  });
});

describe('CompositionLibraryPanel — streams replace the Livestream tab', () => {
  beforeEach(() => {
    addStreamMock.mockReset();
  });

  it('no longer renders a Livestream tab', () => {
    render(<CompositionLibraryPanel />);
    expect(screen.queryByTestId('library-tab-livestream')).toBeNull();
    expect(screen.queryByTestId('library-livestream-add')).toBeNull();
    // The three real library tabs remain.
    expect(screen.getByTestId('library-tab-designs')).toBeTruthy();
    expect(screen.getByTestId('library-tab-media')).toBeTruthy();
    expect(screen.getByTestId('library-tab-widgets')).toBeTruthy();
  });

  it('surfaces an "Add a stream" affordance on the Media tab', () => {
    render(<CompositionLibraryPanel />);
    fireEvent.click(screen.getByTestId('library-tab-media'));
    expect(screen.getByTestId('library-add-stream')).toBeTruthy();
  });

  it('adding a stream inserts an asset-backed {kind:"stream"} placement', async () => {
    addStreamMock.mockResolvedValue({
      asset: {
        id: 'asset-stream-1',
        originalName: 'Front camera',
        fileName: 'Front camera',
      },
    });

    render(<CompositionLibraryPanel />);
    fireEvent.click(screen.getByTestId('library-tab-media'));
    fireEvent.click(screen.getByTestId('library-add-stream'));

    // AddStreamDialog is now open — fill a valid (non-embed) HLS URL + submit.
    const url = screen.getByTestId('stream-url-input') as HTMLInputElement;
    fireEvent.change(url, {
      target: { value: 'https://cdn.example.com/live.m3u8' },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('stream-submit'));
    });

    await waitFor(() => {
      expect(addStreamMock).toHaveBeenCalledTimes(1);
    });

    const placements = useCompositionEditorStore.getState().placements;
    expect(placements).toHaveLength(1);
    const content = placements[0]!.content;
    expect(content.kind).toBe('stream');
    if (content.kind !== 'stream') throw new Error('expected stream content');
    expect(content.mediaAssetId).toBe('asset-stream-1');
  });
});
