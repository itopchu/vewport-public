import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  CompositionStatus,
  MediaAssetStatus,
  MediaType,
  type Composition,
  type Design,
  type MediaAsset,
} from '@vewport/shared-types';
import { AddContentDialog } from '../AddContentDialog';

// next-intl: echo "<ns>.<key>" (with interpolations) — assertions target
// behaviour (tabs, filter, add callbacks), not copy.
vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const base = `${ns}.${key}`;
      if (!vars) return base;
      return `${base}(${Object.values(vars).map(String).join(',')})`;
    },
  useLocale: (): string => 'en',
}));

// The previews are unit-tested on their own; stub them to keep this test
// about picker behaviour (they'd otherwise fire their own lazy fetches).
vi.mock('@/components/compositions/CompositionMiniPreview', () => ({
  CompositionMiniPreview: ({
    composition,
  }: {
    composition: Pick<Composition, 'id'>;
  }) => <div data-testid="mini-preview" data-composition-id={composition.id} />,
}));
vi.mock('@/components/designs/DesignPreview', () => ({
  DesignPreview: ({ design }: { design: Pick<Design, 'id'> }) => (
    <div data-testid="design-preview" data-design-id={design.id} />
  ),
}));

// MediaGrid is the shared library grid; stub it with plain per-asset buttons
// so we can assert the READY gating of the dialog's onSelect handler.
vi.mock('@/components/media/MediaGrid', () => ({
  MediaGrid: ({
    assets,
    onSelect,
  }: {
    assets: MediaAsset[];
    onSelect?: (asset: MediaAsset) => void;
  }) => (
    <div>
      {assets.map((a) => (
        <button
          key={a.id}
          type="button"
          data-testid={'grid-asset-' + a.id}
          onClick={() => onSelect?.(a)}
        >
          {a.fileName}
        </button>
      ))}
    </div>
  ),
}));

const media = vi.hoisted(() => ({
  assets: [] as unknown[],
}));
vi.mock('@/hooks/useMedia', () => ({
  useMediaList: () => ({
    data: { pages: [{ data: media.assets }] },
    isLoading: false,
  }),
  flattenMediaPages: (data: { pages: Array<{ data: unknown[] }> } | undefined) =>
    data ? data.pages.flatMap((p) => p.data) : [],
}));

function makeComposition(id: string, name: string): Composition {
  return {
    id,
    organizationId: 'org-1',
    name,
    description: null,
    canvasW: 1920,
    canvasH: 1080,
    backgroundColor: null,
    placements: [],
    audioTrack: null,
    thumbnailUrl: null,
    status: CompositionStatus.DRAFT,
    currentVersion: 1,
    isAuto: false,
    createdById: null,
    lastEditedById: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  };
}

function makeDesign(id: string, name: string): Design {
  return {
    id,
    name,
    updatedAt: '2026-07-01T00:00:00.000Z',
    createdAt: '2026-07-01T00:00:00.000Z',
    thumbnailUrl: null,
    canvasData: null,
    width: 1920,
    height: 1080,
  } as unknown as Design;
}

function makeAsset(
  id: string,
  status: MediaAssetStatus,
  mediaType: MediaType = MediaType.IMAGE,
): MediaAsset {
  return {
    id,
    fileName: id + '.png',
    originalName: id + '.png',
    mediaType,
    status,
  } as MediaAsset;
}

function renderDialog(
  overrides: Partial<Parameters<typeof AddContentDialog>[0]> = {},
): {
  onAddComposition: ReturnType<typeof vi.fn>;
  onAddDesign: ReturnType<typeof vi.fn>;
  onAddMedia: ReturnType<typeof vi.fn>;
  onOpenChange: ReturnType<typeof vi.fn>;
} {
  const handlers = {
    onAddComposition: vi.fn(),
    onAddDesign: vi.fn(),
    onAddMedia: vi.fn(),
    onOpenChange: vi.fn(),
  };
  render(
    <AddContentDialog
      open
      compositions={[
        makeComposition('c-1', 'Welcome loop'),
        makeComposition('c-2', 'Menu board'),
      ]}
      compositionsTruncated={false}
      designs={[makeDesign('d-1', 'Poster A'), makeDesign('d-2', 'Poster B')]}
      designsTruncated={false}
      {...handlers}
      {...overrides}
    />,
  );
  return handlers;
}

describe('AddContentDialog — unified picker', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    media.assets = [];
  });

  it('leads with composition thumbnail cards; clicking one calls onAddComposition and keeps the dialog open', () => {
    const { onAddComposition, onOpenChange } = renderDialog();

    expect(screen.getAllByTestId('mini-preview')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('playlist-add-composition-c-2'));
    expect(onAddComposition).toHaveBeenCalledTimes(1);
    expect(onAddComposition).toHaveBeenCalledWith('c-2');
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('search filters the active tab by name (locale-stable, case-insensitive)', () => {
    renderDialog();

    fireEvent.change(screen.getByTestId('playlist-picker-search'), {
      target: { value: 'WELCOME' },
    });
    expect(screen.queryByTestId('playlist-add-composition-c-1')).not.toBeNull();
    expect(screen.queryByTestId('playlist-add-composition-c-2')).toBeNull();
  });

  it('designs tab renders design previews and clicking calls onAddDesign', () => {
    const { onAddDesign } = renderDialog();

    // Radix Tabs activates on mousedown (button 0), not on a bare click.
    fireEvent.mouseDown(screen.getByTestId('playlist-picker-tab-designs'), {
      button: 0,
    });
    expect(screen.getAllByTestId('design-preview')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('playlist-add-design-d-1'));
    expect(onAddDesign).toHaveBeenCalledTimes(1);
    expect(onAddDesign).toHaveBeenCalledWith('d-1');
  });

  it('media tab adds READY assets only (processing tiles are inert)', () => {
    media.assets = [
      makeAsset('m-ready', MediaAssetStatus.READY),
      makeAsset('m-proc', MediaAssetStatus.PROCESSING),
    ];
    const { onAddMedia } = renderDialog();

    fireEvent.mouseDown(screen.getByTestId('playlist-picker-tab-media'), {
      button: 0,
    });
    fireEvent.click(screen.getByTestId('grid-asset-m-proc'));
    expect(onAddMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('grid-asset-m-ready'));
    expect(onAddMedia).toHaveBeenCalledTimes(1);
    expect(onAddMedia.mock.calls[0]?.[0]).toMatchObject({ id: 'm-ready' });
  });

  it('shows the truncation note when the loaded page was cut at the page size', () => {
    renderDialog({ compositionsTruncated: true });
    // Echo-mock renders the key + interpolated count.
    expect(
      screen.getByText('playlists.editor.picker.truncated(2)'),
    ).toBeDefined();
  });
});
