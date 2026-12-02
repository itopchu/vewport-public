'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { Design } from '@vewport/shared-types';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { DesignActionsMenu } from '@/components/designs/DesignActionsMenu';
import { SampleBadge } from '@/components/onboarding/SampleBadge';
import { DisabledByVewportBadge } from '@/components/moderation/DisabledByVewportBadge';
import { useFormatRelativeTime } from '@/components/screens/useFormatRelativeTime';
import {
  useBulkSelection,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { cn } from '@/lib/utils';

type DesignStatusKey = 'draft' | 'published' | 'archived';

function statusTone(status: Design['status']): BadgeTone {
  switch (status) {
    case 'published':
      return 'success';
    case 'archived':
      return 'warning';
    default:
      return 'neutral';
  }
}

interface DesignRowProps {
  design: Design;
}

/**
 * Dense Details-mode row for the Designs list (Windows-Explorer-style
 * alternative to the Icons grid). Columns collapse to a stacked meta
 * line below `sm` so it stays readable on a phone.
 *
 * Bulk-select state is read straight from the route-keyed selection
 * store so the sticky <BulkActionBar> stays in sync without the page
 * having to prop-drill checked state into every row.
 */
export function DesignRow({ design }: DesignRowProps): JSX.Element {
  const tRow = useTranslations('designs.row');
  const tCard = useTranslations('designs.card');
  const tStatus = useTranslations('designs.statusBadge');
  const formatRelativeTime = useFormatRelativeTime();

  const selectedIds = useBulkSelection('designs');
  const toggleSelection = useBulkSelectionStore((s) => s.toggle);
  const checked = selectedIds.has(design.id);

  return (
    <div
      data-testid="design-row"
      data-design-id={design.id}
      className={cn(
        'group relative flex items-center gap-3 border-b border-border px-4 py-2 transition-colors last:border-b-0 hover:bg-bg-tertiary/40',
        checked && 'bg-accent-primary-muted/30',
      )}
    >
      {/* Stretched link — the whole row opens the design editor.
          Interactive children (checkbox) re-assert with relative
          z-10. */}
      <Link
        href={`/designs/${design.id}`}
        className="absolute inset-0 z-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        aria-label={tRow('openAria', { name: design.name })}
        data-testid={'design-row-link-' + design.id}
      />

      <label
        className={cn(
          'relative z-10 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded transition-opacity max-lg:h-11 max-lg:w-11',
          checked ? 'opacity-100' : 'opacity-100 lg:opacity-0 lg:focus-within:opacity-100 lg:group-hover:opacity-100',
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <input
          type="checkbox"
          data-testid="design-row-checkbox"
          checked={checked}
          onChange={(e) =>
            toggleSelection('designs', design.id, e.target.checked)
          }
          aria-label={tCard('selectAria', { name: design.name })}
          className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
        />
      </label>

      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-text-primary">{design.name}</span>
            {design.isSample && <SampleBadge hideIcon />}
            {design.disabledAt != null && (
              <DisabledByVewportBadge
                hideIcon
                className="shrink-0"
                reason={design.disabledReason ?? null}
              />
            )}
          </div>
          {/* Mobile-only meta — desktop columns are hidden below sm. */}
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-text-tertiary sm:hidden">
            <span className="font-mono">
              {design.width}×{design.height}
            </span>
            <span aria-hidden>·</span>
            <span>v{design.currentVersion}</span>
            <span aria-hidden>·</span>
            <span>{tRow('updatedShort', { time: formatRelativeTime(design.updatedAt) })}</span>
          </div>
        </div>
      </div>

      <span className="hidden w-28 text-right font-mono text-xs text-text-tertiary sm:block">
        {design.width}×{design.height}
      </span>
      <span className="hidden w-16 text-right text-xs text-text-tertiary sm:block">
        v{design.currentVersion}
      </span>
      <span className="hidden w-24 text-right sm:block">
        <Badge tone={statusTone(design.status)}>{tStatus(design.status as DesignStatusKey)}</Badge>
      </span>
      <span className="hidden w-28 text-right text-xs text-text-tertiary sm:block">
        {formatRelativeTime(design.updatedAt)}
      </span>

      {/* Shared per-item actions kebab (Save as template / Delete) —
          same component the Icons-view card mounts (Rule 14). z-10 so it
          sits above the stretched row link. */}
      <span className="relative z-10 shrink-0">
        <DesignActionsMenu design={design} />
      </span>
    </div>
  );
}
