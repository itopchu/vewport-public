import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  TemplateCategory,
  type DesignData,
  type DesignTemplate,
} from '@vewport/shared-types';

/**
 * RTL coverage for the D1c/D2/D3 TemplateCard fixes:
 *
 *   D2a — templates with NO server thumbnail (all 31 seeded system
 *         templates) get the same tier-2 lazy client canvas render the
 *         designs list has (`getDesignPreviewUrl` behind an
 *         IntersectionObserver).
 *   D2b — a user template's `thumbnailUrl` is passed through
 *         `resolveThumbnailUrl` (raw relative `/uploads/...` paths 404
 *         against the web origin in production).
 *   D3  — the name is the primary line (wraps, never truncated by the
 *         pill) and the category is a small tone-neutral chip off the
 *         name row; the EMERGENCY category key resolves.
 *   D1c — the armed delete uses the `--danger` token pair and the
 *         unarmed trash is tinted with `--tone-error-fg`.
 */

const CATALOG: Record<string, string> = {
  'templates.card.thumbnailAlt': 'Preview of {name}',
  'templates.card.use': 'Use',
  'templates.card.edit': 'Edit',
  'templates.card.editAriaLabel': 'Edit template',
  'templates.card.delete': 'Delete',
  'templates.card.deleteArmed': 'Confirm?',
  'templates.card.deleteAriaLabel': 'Delete template',
  'templates.card.deleteArmedAriaLabel': 'Confirm delete template',
  'templates.card.categoryAriaLabel': 'Show {category} templates',
  'templates.card.savedOn': 'Saved on {date}',
  'templates.card.usageCountShort': 'Used {count}x',
  'templates.card.usageCountTitle': 'Used {count} times',
  'templates.category.EMERGENCY': 'Emergency',
  'templates.category.RETAIL': 'Retail',
  'common.deleting': 'Deleting…',
};

vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const raw = CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
      if (!vars) return raw;
      return raw.replace(/\{(\w+)\}/g, (_m, name: string) =>
        vars[name] !== undefined ? String(vars[name]) : '',
      );
    },
  useLocale: (): string => 'en',
}));

// The animated overlay pulls the renderer bundle — out of scope here.
vi.mock('@/components/shared/DesignAnimatedLayer', () => ({
  DesignAnimatedLayer: (): null => null,
}));

const getDesignPreviewUrlMock = vi.fn();
vi.mock('@/lib/design-preview', () => ({
  getDesignPreviewUrl: (
    d: Pick<DesignTemplate, 'id' | 'updatedAt'>,
    loader?: () => Promise<DesignData | null>,
  ) => getDesignPreviewUrlMock(d, loader),
}));

const resolveThumbnailUrlMock = vi.fn(
  (url: string | null | undefined, version?: string | number | null) =>
    url ? `https://api.test${url}?v=${String(version)}` : null,
);
vi.mock('@/lib/thumbnail-url', () => ({
  resolveThumbnailUrl: (
    url: string | null | undefined,
    version?: string | number | null,
  ) => resolveThumbnailUrlMock(url, version),
}));

const getTemplateMock = vi.fn();
vi.mock('@/lib/templates-api', () => ({
  getTemplate: (id: string) => getTemplateMock(id),
}));

vi.mock('@/lib/design-animation-preview', () => ({
  templateToRenderData: (t: DesignTemplate): DesignData | null =>
    t.canvasData ?? null,
  loadRenderData: (
    _key: string,
    loader: () => Promise<DesignData | null>,
  ): Promise<DesignData | null> => loader(),
}));

import { TemplateCard } from '../TemplateCard';

/** Minimal IntersectionObserver stub — tests trigger visibility manually. */
class IOStub {
  static instances: IOStub[] = [];
  constructor(
    private readonly cb: (entries: Array<{ isIntersecting: boolean }>) => void,
  ) {
    IOStub.instances.push(this);
  }
  observe(): void {}
  disconnect(): void {}
  unobserve(): void {}
  intersect(): void {
    this.cb([{ isIntersecting: true }]);
  }
}

function tpl(overrides: Partial<DesignTemplate> = {}): DesignTemplate {
  return {
    id: 'tpl-1',
    name: 'Evacuation notice with a deliberately long name that wraps',
    description: null,
    category: TemplateCategory.EMERGENCY,
    thumbnailUrl: null,
    width: 1920,
    height: 1080,
    isSystem: true,
    usageCount: 3,
    organizationId: null,
    createdByUserId: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
    ...overrides,
  };
}

describe('TemplateCard', () => {
  beforeEach(() => {
    IOStub.instances = [];
    vi.stubGlobal(
      'IntersectionObserver',
      IOStub as unknown as typeof IntersectionObserver,
    );
    getDesignPreviewUrlMock.mockReset().mockResolvedValue('blob:preview-1');
    getTemplateMock.mockReset();
    resolveThumbnailUrlMock.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('resolves a user template thumbnail through resolveThumbnailUrl (D2b)', () => {
    const template = tpl({
      isSystem: false,
      thumbnailUrl: '/uploads/thumbnails/tpl-1.jpg',
    });
    const { getByAltText } = render(
      <TemplateCard template={template} onUse={vi.fn()} />,
    );

    expect(resolveThumbnailUrlMock).toHaveBeenCalledWith(
      '/uploads/thumbnails/tpl-1.jpg',
      template.updatedAt,
    );
    const img = getByAltText(
      `Preview of ${template.name}`,
    ) as HTMLImageElement;
    expect(img.src).toBe(
      `https://api.test/uploads/thumbnails/tpl-1.jpg?v=${template.updatedAt}`,
    );
    // The thumbnail tier is active — the lazy client render never fires.
    expect(getDesignPreviewUrlMock).not.toHaveBeenCalled();
  });

  it('client-renders canvasData when there is no server thumbnail (D2a)', async () => {
    const template = tpl(); // thumbnailUrl: null — like every seeded system template
    const { getByAltText } = render(
      <TemplateCard template={template} onUse={vi.fn()} />,
    );

    // Off-screen: nothing rendered yet (lazy via IntersectionObserver).
    expect(getDesignPreviewUrlMock).not.toHaveBeenCalled();

    act(() => {
      IOStub.instances.forEach((io) => io.intersect());
    });

    await waitFor(() => {
      const img = getByAltText(
        `Preview of ${template.name}`,
      ) as HTMLImageElement;
      expect(img.src).toContain('blob:preview-1');
    });
    expect(getDesignPreviewUrlMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tpl-1', updatedAt: template.updatedAt }),
      expect.any(Function),
    );
  });

  it('renders the EMERGENCY category as a translated tone-neutral chip off the name row (D3)', () => {
    const { getByTestId, getByText } = render(
      <TemplateCard
        template={tpl()}
        onUse={vi.fn()}
        onCategoryClick={vi.fn()}
      />,
    );

    const chip = getByTestId('template-category-pill');
    // Translated — never the raw "templates.category.EMERGENCY" string.
    expect(chip.textContent).toBe('Emergency');
    // Muted tone-neutral pair, and no shrink-0 width-stealing on the
    // name row (the chip lives in its own meta row now).
    expect(chip.className).toContain('var(--tone-neutral-bg)');
    expect(chip.className).toContain('var(--tone-neutral-fg)');
    expect(chip.className).not.toContain('shrink-0');

    const name = getByText(tpl().name);
    expect(name.className).toContain('line-clamp-2');
    expect(name.className).toContain('font-medium');
    // The chip moved OUT of the heading's row.
    expect(name.parentElement).not.toBe(chip.parentElement);
  });

  it('arms delete with the danger token pair and tints the unarmed trash (D1c)', () => {
    const { getByTestId } = render(
      <TemplateCard template={tpl()} onUse={vi.fn()} onDelete={vi.fn()} />,
    );

    const del = getByTestId('template-delete');
    // Unarmed: danger-tinted foreground so delete reads as destructive.
    expect(del.className).toContain('var(--tone-error-fg)');

    fireEvent.click(del);
    // Armed: the solid danger pair — no raw palette colors (the old
    // classes were `bg-status-error text-white hover:bg-red-400`).
    expect(del.className).toContain('var(--danger)');
    expect(del.className).toContain('var(--danger-on)');
    expect(del.className).not.toContain('red-400');
    expect(del.className).not.toContain('text-white');
    expect(del.textContent).toContain('Confirm?');
  });
});
