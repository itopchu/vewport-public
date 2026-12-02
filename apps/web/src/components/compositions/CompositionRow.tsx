'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { Composition } from '@vewport/shared-types';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { CompositionActionsMenu } from '@/components/compositions/CompositionActionsMenu';
import { CompositionMiniPreview } from '@/components/compositions/CompositionMiniPreview';
import { useFormatRelativeTime } from '@/components/screens/useFormatRelativeTime';

type CompositionStatusKey = 'draft' | 'published' | 'archived';

function statusTone(status: Composition['status']): BadgeTone {
  switch (status) {
    case 'published':
      return 'success';
    case 'archived':
      return 'warning';
    default:
      return 'neutral';
  }
}

interface CompositionRowProps {
  composition: Composition;
}

/**
 * Dense Details-mode row for the Compositions list. Columns collapse to
 * a stacked meta line below `sm` so it stays readable on a phone.
 */
export function CompositionRow({
  composition,
}: CompositionRowProps): JSX.Element {
  const t = useTranslations('compositions.row');
  const tCard = useTranslations('compositions.card');
  const tStatus = useTranslations('compositions.statusBadge');
  const formatRelativeTime = useFormatRelativeTime();
  const placementCount = composition.placements?.length ?? 0;

  return (
    <div
      data-testid="composition-row"
      data-composition-id={composition.id}
      className="group relative flex items-center gap-3 border-b border-border px-4 py-2 transition-colors last:border-b-0 hover:bg-bg-tertiary/40"
    >
      <Link
        href={`/compositions/${composition.id}`}
        className="absolute inset-0 z-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        aria-label={t('openAria', { name: composition.name })}
      />
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="relative z-0 hidden h-9 w-16 shrink-0 overflow-hidden rounded border border-border bg-bg-tertiary sm:block">
          <CompositionMiniPreview composition={composition} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-text-primary">
            {composition.name}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-text-tertiary sm:hidden">
            <span className="font-mono">
              {composition.canvasW}×{composition.canvasH}
            </span>
            <span aria-hidden>·</span>
            <span>{tCard('placements', { count: placementCount })}</span>
            <span aria-hidden>·</span>
            <span>{t('updatedShort', { time: formatRelativeTime(composition.updatedAt) })}</span>
          </div>
        </div>
      </div>

      <span className="hidden w-28 text-right font-mono text-xs text-text-tertiary sm:block">
        {composition.canvasW}×{composition.canvasH}
      </span>
      <span className="hidden w-24 text-right text-xs text-text-tertiary sm:block">
        {tCard('placements', { count: placementCount })}
      </span>
      <span className="hidden w-24 text-right sm:block">
        <Badge tone={statusTone(composition.status)}>
          {tStatus(composition.status as CompositionStatusKey)}
        </Badge>
      </span>
      <span className="hidden w-28 text-right text-xs text-text-tertiary sm:block">
        {formatRelativeTime(composition.updatedAt)}
      </span>

      {/* Per-item actions — sits above the stretched row link. */}
      <div className="relative z-10 shrink-0">
        <CompositionActionsMenu composition={composition} />
      </div>
    </div>
  );
}
