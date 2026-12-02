'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import type { Composition } from '@vewport/shared-types';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { Card, CardContent } from '@/components/shared/card';
import { CompositionActionsMenu } from '@/components/compositions/CompositionActionsMenu';
import { CompositionMiniPreview } from '@/components/compositions/CompositionMiniPreview';
import { cn } from '@/lib/utils';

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

interface CompositionCardProps {
  composition: Composition;
}

/**
 * Icons-view card for the Compositions list. The preview is a *live*
 * composite mini-render ({@link CompositionMiniPreview}): every design /
 * media placement painted as a positioned thumbnail at its transform, so it
 * always matches the composition's current content. It falls back to a typed
 * placeholder (canvas ratio) when the composition is empty or nothing resolves.
 */
export function CompositionCard({
  composition,
}: CompositionCardProps): JSX.Element {
  const t = useTranslations('compositions.card');
  const tStatus = useTranslations('compositions.statusBadge');
  const { formatDate } = useDateFormatter();
  const placementCount = composition.placements?.length ?? 0;

  return (
    <Card
      className="group relative overflow-hidden p-0 transition-colors hover:border-accent-primary"
      data-testid="composition-card"
      data-composition-id={composition.id}
    >
      <Link
        href={`/compositions/${composition.id}`}
        aria-label={t('openAria', { name: composition.name })}
        className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
      >
        <div className="relative aspect-video overflow-hidden bg-bg-tertiary">
          <CompositionMiniPreview composition={composition} />
        </div>
        <CardContent className="flex flex-col gap-1 p-2.5">
          <h3
            data-testid="composition-card-name"
            className="truncate pr-7 text-sm font-semibold text-text-primary"
          >
            {composition.name}
          </h3>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-text-tertiary">
            <span className="whitespace-nowrap">
              {t('placements', { count: placementCount })}
            </span>
            <Badge tone={statusTone(composition.status)} size="xs">
              {tStatus(composition.status as CompositionStatusKey)}
            </Badge>
            <span className={cn('ml-auto whitespace-nowrap text-text-tertiary')}>
              {formatDate(composition.updatedAt)}
            </span>
          </div>
        </CardContent>
      </Link>

      {/* Action menu — sits above the link, hover/focus revealed. */}
      <div className="absolute right-2 top-2">
        <CompositionActionsMenu composition={composition} />
      </div>
    </Card>
  );
}
