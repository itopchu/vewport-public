'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { LayoutTemplate, Pencil, Trash2 } from 'lucide-react';
import type {
  DesignTemplate,
  TemplateCategory,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Thumbnail } from '@/components/shared/Thumbnail';
import { DesignAnimatedLayer } from '@/components/shared/DesignAnimatedLayer';
import { cn } from '@/lib/utils';
import { templateCategoryKey } from '@/lib/format-template-category';
import {
  loadRenderData,
  templateToRenderData,
} from '@/lib/design-animation-preview';
import { getDesignPreviewUrl } from '@/lib/design-preview';
import { resolveThumbnailUrl } from '@/lib/thumbnail-url';
import { getTemplate } from '@/lib/templates-api';

interface TemplateCardProps {
  template: DesignTemplate;
  onUse: (template: DesignTemplate) => void;
  className?: string;
  /**
   * If provided, renders a small trash icon that arms on first click and
   * calls `onDelete` on confirm (3s timeout). Only user templates ever
   * pass this prop (system templates are immutable).
   */
  onDelete?: () => void | Promise<void>;
  /**
   * If provided, renders an "Edit" pencil button next to the delete
   * trash. Only user templates pass this prop.
   */
  onEdit?: (template: DesignTemplate) => void;
  /**
   * When true, renders a subline under the name showing the save date.
   * Intended for the "Your organization" tab where author attribution
   * matters.
   */
  showAuthor?: boolean;
  /**
   * If provided, the category pill becomes a button that calls this with
   * the template's category. The page wires it to its category filter so
   * users can drill into "all Healthcare templates" with one click.
   * When omitted, the pill stays a passive span (e.g. inside a preview).
   */
  onCategoryClick?: (category: TemplateCategory) => void;
}

/**
 * Grid card for the template gallery. Thumbnail + name + category pill +
 * usage count + CTA button. Uses an <img> rather than next/image because
 * the seed script points at a placeholder service whose domain we don't
 * want to whitelist in next.config.
 *
 * Session 6.2 Track A additions:
 *   - Optional `onDelete` surfacing a 2-step armed trash button.
 *   - Optional `showAuthor` rendering a "Saved on DATE" subline (the
 *     creator's display name isn't carried on the wire yet, so we only
 *     format the save date here).
 */
export function TemplateCard({
  template,
  onUse,
  className,
  onDelete,
  onEdit,
  showAuthor = false,
  onCategoryClick,
}: TemplateCardProps): JSX.Element {
  const tCard = useTranslations('templates.card');
  const tCategory = useTranslations('templates.category');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }),
    [locale],
  );
  const [armed, setArmed] = useState<boolean>(false);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [thumbFailed, setThumbFailed] = useState<boolean>(false);
  const [rendered, setRendered] = useState<string | null>(null);
  const previewHostRef = useRef<HTMLDivElement>(null);

  // Tier 1: the server thumbnail — resolved against the API origin (a raw
  // relative `/uploads/...` path would 404 against the WEB origin in
  // production) and cache-busted on `updatedAt`, exactly like DesignPreview.
  const resolvedThumb = resolveThumbnailUrl(
    template.thumbnailUrl,
    template.updatedAt,
  );
  const hasThumb = Boolean(resolvedThumb) && !thumbFailed;
  // Shared with DesignAnimatedLayer below so the static preview render and
  // the animated overlay fetch the full template ONCE between them.
  const renderCacheKey = `template:${template.id}@${template.updatedAt}`;

  // Tier 2: lazy client canvas render of `canvasData` — templates ARE
  // designs data-wise, so this reuses the designs' IntersectionObserver +
  // render-queue + LRU pipeline (`getDesignPreviewUrl`). Covers the 31
  // system templates seeded with thumbnail_url=NULL and any 404'd user
  // thumbnail. Deps are stable primitives only (see DesignPreview for why).
  useEffect(() => {
    if (hasThumb) return;
    const node = previewHostRef.current;
    if (!node) return;
    let active = true;
    let started = false;
    const io = new IntersectionObserver(
      (entries) => {
        if (started || !entries.some((e) => e.isIntersecting)) return;
        started = true;
        io.disconnect();
        getDesignPreviewUrl(
          {
            id: template.id,
            updatedAt: template.updatedAt,
            canvasData: template.canvasData ?? null,
          },
          () =>
            // The gallery list strips `canvasData` — share the lazy full
            // fetch (and its cache) with DesignAnimatedLayer's loader.
            loadRenderData(renderCacheKey, async () =>
              templateToRenderData(await getTemplate(template.id)),
            ),
        ).then((url) => {
          if (active) setRendered(url);
        });
      },
      { rootMargin: '200px' },
    );
    io.observe(node);
    return (): void => {
      active = false;
      io.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template.id, template.updatedAt, hasThumb]);

  // Disarm after 3s so a stale armed state doesn't lurk.
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 3000);
    return () => window.clearTimeout(t);
  }, [armed]);

  const handleDeleteClick = async (): Promise<void> => {
    if (!onDelete) return;
    if (!armed) {
      setArmed(true);
      return;
    }
    setDeleting(true);
    try {
      await onDelete();
    } finally {
      setDeleting(false);
      setArmed(false);
    }
  };

  const categoryKey = templateCategoryKey(template.category);
  const categoryLabel = tCategory(categoryKey);
  const savedDate = ((): string => {
    const d = new Date(template.createdAt);
    if (Number.isNaN(d.getTime())) return template.createdAt;
    return dateFmt.format(d);
  })();

  const deleteLabel = deleting
    ? tCommon('deleting')
    : armed
      ? tCard('deleteArmed')
      : tCard('delete');
  const deleteAriaLabel = armed
    ? tCard('deleteArmedAriaLabel')
    : tCard('deleteAriaLabel');

  return (
    <div
      data-testid="template-card"
      data-template-id={template.id}
      data-template-name={template.name}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-xl border border-border bg-bg-secondary transition-colors hover:border-accent-primary',
        className,
      )}
    >
      <div
        ref={previewHostRef}
        className="relative aspect-video w-full overflow-hidden bg-bg-tertiary"
      >
        <Thumbnail
          src={hasThumb ? resolvedThumb : rendered}
          alt={tCard('thumbnailAlt', { name: template.name })}
          fallbackIcon={LayoutTemplate}
          className="h-full w-full"
          imgClassName="object-contain transition-transform group-hover:scale-105"
          onError={() => {
            // Only the server thumbnail can 404 — fall through to the
            // client canvas render tier. A failed object URL keeps the icon.
            if (hasThumb) setThumbFailed(true);
          }}
        />
        <DesignAnimatedLayer
          cacheKey={renderCacheKey}
          // The gallery list strips `canvasData` (payload weight) — fetch the
          // full template lazily, like DesignPreview does for designs. The
          // inline copy is used when present (e.g. a just-created template).
          load={async () =>
            templateToRenderData(
              template.canvasData ? template : await getTemplate(template.id),
            )
          }
        />
        {(onEdit || onDelete) && (
          <div className="absolute right-2 top-2 flex items-center gap-1">
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(template)}
                data-testid="template-edit"
                aria-label={tCard('editAriaLabel')}
                className={cn(
                  'inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium shadow-sm transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
                  'bg-bg-primary/80 text-text-secondary backdrop-blur hover:bg-bg-primary hover:text-text-primary',
                )}
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
                {tCard('edit')}
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                onClick={() => void handleDeleteClick()}
                disabled={deleting}
                data-testid="template-delete"
                aria-label={deleteAriaLabel}
                className={cn(
                  'inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium shadow-sm transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
                  armed
                    ? 'bg-[color:var(--danger)] text-[color:var(--danger-on)] hover:bg-[color:color-mix(in_oklch,var(--danger)_90%,white)]'
                    : 'bg-bg-primary/80 text-[color:var(--tone-error-fg)] backdrop-blur hover:bg-[color:var(--tone-error-bg)]',
                  deleting && 'pointer-events-none opacity-70',
                )}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                {deleteLabel}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-2.5">
        {/* Name is the primary line — full width, wraps to two lines. The
            category moved off the name row (it was a shrink-0 pill stealing
            width and truncating names) into a small muted chip below. */}
        <h3 className="line-clamp-2 text-sm font-medium text-text-primary">
          {template.name}
        </h3>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {onCategoryClick ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCategoryClick(template.category);
              }}
              data-testid="template-category-pill"
              aria-label={tCard('categoryAriaLabel', { category: categoryLabel })}
              className="rounded-full bg-[color:var(--tone-neutral-bg)] px-2 py-0.5 text-xs font-medium text-[color:var(--tone-neutral-fg)] transition-colors hover:bg-accent-primary-muted hover:text-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
            >
              {categoryLabel}
            </button>
          ) : (
            <span
              data-testid="template-category-pill"
              className="rounded-full bg-[color:var(--tone-neutral-bg)] px-2 py-0.5 text-xs font-medium text-[color:var(--tone-neutral-fg)]"
            >
              {categoryLabel}
            </span>
          )}
          {showAuthor && (
            <p
              className="text-xs text-text-tertiary"
              data-testid="template-author"
            >
              {tCard('savedOn', { date: savedDate })}
            </p>
          )}
        </div>
        {template.description && (
          <p className="line-clamp-2 text-xs text-text-secondary">
            {template.description}
          </p>
        )}
        <div className="mt-auto flex items-center justify-between gap-2">
          <span
            className="text-xs text-text-tertiary"
            data-testid="template-usage-count"
            title={tCard('usageCountTitle', { count: template.usageCount })}
          >
            {tCard('usageCountShort', { count: template.usageCount })}
          </span>
          <Button
            size="sm"
            className="h-7 px-2.5 text-xs"
            onClick={() => onUse(template)}
            data-testid="template-use-button"
          >
            {tCard('use')}
          </Button>
        </div>
      </div>
    </div>
  );
}
