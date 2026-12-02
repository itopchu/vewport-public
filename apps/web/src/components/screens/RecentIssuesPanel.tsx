'use client';

import { useTranslations } from 'next-intl';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import {
  ScreenDiagnosticKind,
  ScreenStatus,
  type ScreenDiagnostic,
} from '@vewport/shared-types';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shared/card';
import { cn } from '@/lib/utils';
import { useFormatRelativeTime } from './useFormatRelativeTime';

interface RecentIssuesPanelProps {
  /** Current screen status — used to highlight the latest error. */
  status: ScreenStatus;
  diagnostics: ScreenDiagnostic[];
  loading: boolean;
  error: string | null;
}

/**
 * Map a diagnostic kind to its `screens.detail.diagnostics.kind.*`
 * translation key. Exhaustive over {@link ScreenDiagnosticKind}.
 */
const KIND_LABEL_KEY: Record<ScreenDiagnosticKind, string> = {
  [ScreenDiagnosticKind.ASSET_DECODE]: 'kind.assetDecode',
  [ScreenDiagnosticKind.NETWORK]: 'kind.network',
  [ScreenDiagnosticKind.RENDERER]: 'kind.renderer',
  [ScreenDiagnosticKind.OOM]: 'kind.oom',
  [ScreenDiagnosticKind.UNKNOWN]: 'kind.unknown',
};

/**
 * "Recent issues" panel for the screen-detail Overview tab. Lists the
 * latest crash diagnostics reported by the player. When the screen's
 * current status is ERROR, the most recent *error* row is highlighted so
 * an operator can immediately see the likely cause.
 */
export function RecentIssuesPanel({
  status,
  diagnostics,
  loading,
  error,
}: RecentIssuesPanelProps): JSX.Element {
  const t = useTranslations('screens.detail.diagnostics');
  const formatRelativeTime = useFormatRelativeTime();

  // Index of the newest error row (recovered rows are skipped). Only
  // highlighted when the screen is currently in ERROR.
  const latestErrorIndex =
    status === ScreenStatus.ERROR
      ? diagnostics.findIndex((d) => !d.recovered)
      : -1;

  return (
    <Card data-testid="screen-recent-issues">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <p className="text-sm text-text-tertiary">{t('loading')}</p>
        ) : error ? (
          <p className="text-sm text-[color:var(--tone-error-fg)]">{error}</p>
        ) : diagnostics.length === 0 ? (
          <p className="text-sm text-text-tertiary">{t('empty')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {diagnostics.map((diag, index) => (
              <DiagnosticRow
                key={diag.id}
                diagnostic={diag}
                highlighted={index === latestErrorIndex}
                kindLabel={t(KIND_LABEL_KEY[diag.kind])}
                recoveredLabel={t('recovered')}
                relativeTime={formatRelativeTime(diag.createdAt)}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

interface DiagnosticRowProps {
  diagnostic: ScreenDiagnostic;
  highlighted: boolean;
  kindLabel: string;
  recoveredLabel: string;
  relativeTime: string;
}

function DiagnosticRow({
  diagnostic,
  highlighted,
  kindLabel,
  recoveredLabel,
  relativeTime,
}: DiagnosticRowProps): JSX.Element {
  const recovered = diagnostic.recovered;
  return (
    <li
      data-testid="diagnostic-row"
      data-recovered={recovered ? 'true' : 'false'}
      data-highlighted={highlighted ? 'true' : 'false'}
      className={cn(
        'flex items-start gap-3 rounded-md border p-3 transition-colors',
        recovered
          ? 'border-border bg-bg-tertiary/40'
          : 'border-border bg-bg-secondary',
        highlighted &&
          'border-status-error/50 bg-[color:var(--tone-error-bg)] ring-1 ring-status-error/30',
      )}
    >
      <span className="mt-0.5 shrink-0" aria-hidden>
        {recovered ? (
          <CheckCircle2 className="h-4 w-4 text-[color:var(--tone-success-fg)]" />
        ) : (
          <AlertTriangle
            className={cn(
              'h-4 w-4',
              highlighted
                ? 'text-[color:var(--tone-error-fg)]'
                : 'text-text-tertiary',
            )}
          />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span
            className={cn(
              'text-sm font-medium',
              recovered
                ? 'text-[color:var(--tone-success-fg)]'
                : highlighted
                  ? 'text-[color:var(--tone-error-fg)]'
                  : 'text-text-primary',
            )}
          >
            {recovered ? recoveredLabel : kindLabel}
          </span>
          <span className="text-xs text-text-tertiary">{relativeTime}</span>
        </div>
        <p className="mt-0.5 break-words text-sm text-text-secondary">
          {diagnostic.message}
        </p>
      </div>
    </li>
  );
}
