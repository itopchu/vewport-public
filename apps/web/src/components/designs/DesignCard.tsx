'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import type { Design } from '@vewport/shared-types';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { Card, CardContent } from '@/components/shared/card';
import { DesignPreview } from '@/components/designs/DesignPreview';
import { DesignActionsMenu } from '@/components/designs/DesignActionsMenu';
import { SampleBadge } from '@/components/onboarding/SampleBadge';
import { DisabledByVewportBadge } from '@/components/moderation/DisabledByVewportBadge';
import { visibleDesignTags } from '@/lib/designs-api';
import {
  useBulkSelection,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { cn } from '@/lib/utils';

type DesignStatusKey = 'draft' | 'published' | 'archived';

/**
 * Map a design lifecycle status to a Badge tone. Anything unknown falls
 * back to `neutral` so a future status (e.g. `archived`) renders without
 * a runtime crash.
 */
function statusTone(status: Design['status']): BadgeTone {
  switch (status) {
    case 'published':
      return 'success';
    case 'draft':
      return 'neutral';
    default:
      return 'neutral';
  }
}

interface DesignCardProps {
  design: Design;
  /** When set, tag chips become buttons that filter the gallery by that
   *  tag; otherwise they render as inert spans (designer's design picker
   *  never passes this and stays unchanged). */
  onTagClick?: (tag: string) => void;
  /** When true, a bulk-select checkbox renders in the thumbnail's
   *  top-right corner (hidden until hover / already-selected). The
   *  designer's design picker omits this and stays unchanged. */
  selectable?: boolean;
  /** When true, the shared per-item {@link DesignActionsMenu} kebab
   *  (Save as template / Delete) renders next to the checkbox. The
   *  designs list passes this; pickers omit it and stay unchanged. */
  withActions?: boolean;
}

export function DesignCard({
  design,
  onTagClick,
  selectable = false,
  withActions = false,
}: DesignCardProps): JSX.Element {
  const tCard = useTranslations('designs.card');
  const tStatus = useTranslations('designs.statusBadge');
  const { formatDate } = useDateFormatter();

  const selectedIds = useBulkSelection('designs');
  const toggleSelection = useBulkSelectionStore((s) => s.toggle);
  const checked = selectable && selectedIds.has(design.id);

  // Drop internal/system tags (e.g. `__gap__`) so the double-underscore
  // namespace never renders as a chip nor becomes a "filter by tag" value.
  const tags = visibleDesignTags(design.tags);

  return (
    <Link
      href={`/designs/${design.id}`}
      data-testid="design-card"
      data-design-id={design.id}
      className="group block"
    >
      <Card
        className={cn(
          'relative overflow-hidden p-0 transition-colors',
          checked
            ? 'border-accent-primary ring-2 ring-accent-primary-muted'
            : 'hover:border-accent-primary',
        )}
      >
        <div className="relative flex aspect-video items-center justify-center overflow-hidden bg-bg-tertiary">
          <DesignPreview design={design} animated imgClassName="object-contain" />
        </div>

        {/* Anchored to the CARD (not the thumbnail div): the thumbnail's
            overflow-hidden would clip the open actions menu on short
            cards (e.g. the 2-col mobile grid); the card is tall enough. */}
        {(selectable || withActions) && (
          <div className="absolute right-2 top-2 z-10 flex items-center gap-1">
            {selectable && (
              <label
                className={cn(
                  'flex h-6 w-6 cursor-pointer items-center justify-center rounded bg-black/50 backdrop-blur transition-opacity max-lg:h-11 max-lg:w-11',
                  checked ? 'opacity-100' : 'opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:focus-within:opacity-100',
                )}
                onClick={(e) => {
                  // Don't navigate when clicking the checkbox area.
                  e.preventDefault();
                  e.stopPropagation();
                }}
              >
                <input
                  type="checkbox"
                  data-testid="design-card-checkbox"
                  checked={checked}
                  onChange={(e) =>
                    toggleSelection('designs', design.id, e.target.checked)
                  }
                  aria-label={tCard('selectAria', { name: design.name })}
                  className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
                />
              </label>
            )}
            {withActions && <DesignActionsMenu design={design} />}
          </div>
        )}
        <CardContent className="flex flex-col gap-1 p-2.5">
          <h3
            data-testid="design-card-name"
            className="truncate text-sm font-semibold text-text-primary"
          >
            {design.name}
          </h3>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-text-tertiary">
            <span className="whitespace-nowrap">
              {design.width}&times;{design.height} &middot; v{design.currentVersion}
            </span>
            <Badge tone={statusTone(design.status)} size="xs">
              {tStatus(design.status as DesignStatusKey)}
            </Badge>
            {design.isSample && <SampleBadge />}
            {design.disabledAt != null && (
              <DisabledByVewportBadge reason={design.disabledReason ?? null} />
            )}
            <span className="ml-auto whitespace-nowrap text-text-tertiary">
              {formatDate(design.updatedAt)}
            </span>
          </div>
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {tags.slice(0, 3).map((tag) => {
                const cls =
                  'rounded-full bg-bg-tertiary px-2 py-0.5 text-3xs font-medium text-text-secondary';
                return onTagClick ? (
                  <button
                    key={tag}
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onTagClick(tag);
                    }}
                    className={cn(cls, 'transition-colors hover:bg-accent-primary-muted hover:text-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]')}
                    aria-label={tCard('filterByTagAria', { tag })}
                  >
                    {tag}
                  </button>
                ) : (
                  <span key={tag} className={cls}>{tag}</span>
                );
              })}
              {tags.length > 3 && (
                <span className="text-3xs text-text-tertiary">+{tags.length - 3}</span>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </Link>
  );
}
