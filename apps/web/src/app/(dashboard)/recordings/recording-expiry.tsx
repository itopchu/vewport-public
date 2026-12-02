'use client';

/**
 * Shared "Auto-deletes …" indicator for preview recordings.
 *
 * Preview recordings are auto-deleted by a per-plan retention sweep
 * (the api stamps `expiresAt` / `retentionDays` on every recording —
 * see `apps/api/.../recording-retention-policy.ts`). The product
 * requirement: a user must be *told* a recording is about to be
 * purged so they can download it first.
 *
 * Tiers, by time-to-expiry:
 *   - already past / overdue → `danger` style, unmistakable.
 *   - ≤ 2 days               → `warning` style, nudges a download.
 *   - otherwise              → quiet `neutral` style.
 *
 * `expiresAt` is null only when the api could not resolve the org's
 * plan; we then render a quiet "Retention unknown" chip rather than
 * hiding the indicator entirely (silence would be worse — the user
 * would assume the recording is permanent).
 */

import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { formatDistanceToNow } from 'date-fns';
import { AlertTriangle, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
/** At or below this many days to expiry, the indicator turns to a warning. */
const WARNING_THRESHOLD_DAYS = 2;

export type RecordingExpiryTone = 'neutral' | 'warning' | 'danger';

export interface ExpiryState {
  tone: RecordingExpiryTone;
  /** Human label, e.g. "Auto-deletes in 5 days" / "Auto-deletes today". */
  label: string;
  /** Absolute date for the `title` tooltip, locale-formatted. */
  absoluteDate: string;
  /** True when the user should be actively nudged to download. */
  isUrgent: boolean;
}

interface RecordingExpiryProps {
  /** ISO-8601 expiry timestamp from `PreviewRecording.expiresAt`. */
  expiresAt: string | null;
  /** Per-plan retention window — used for the explanatory tooltip. */
  retentionDays: number | null;
  /** `'inline'` is the dense list-row chip; `'block'` is the detail-page banner. */
  variant?: 'inline' | 'block';
  testId?: string;
}

type RecordingsTranslator = ReturnType<typeof useTranslations>;

/**
 * Compute the expiry tier + label. Pure (apart from the injected
 * translator) so callers can also use it to decide row emphasis
 * without rendering the component.
 *
 * `now` is injected so tests are deterministic.
 */
export function deriveExpiryState(
  expiresAt: string | null,
  now: number,
  t: RecordingsTranslator,
  locale: string,
): ExpiryState {
  if (!expiresAt) {
    return {
      tone: 'neutral',
      label: t('expiry.unknown'),
      absoluteDate: '',
      isUrgent: false,
    };
  }
  const expiryMs = new Date(expiresAt).getTime();
  if (Number.isNaN(expiryMs)) {
    return {
      tone: 'neutral',
      label: t('expiry.unknown'),
      absoluteDate: expiresAt,
      isUrgent: false,
    };
  }
  const absoluteDate = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
  }).format(new Date(expiryMs));
  const msLeft = expiryMs - now;

  if (msLeft <= 0) {
    return {
      tone: 'danger',
      label: t('expiry.expired'),
      absoluteDate,
      isUrgent: true,
    };
  }
  if (msLeft <= MS_PER_DAY) {
    return {
      tone: 'danger',
      label: t('expiry.today'),
      absoluteDate,
      isUrgent: true,
    };
  }
  if (msLeft <= 2 * MS_PER_DAY) {
    return {
      tone: 'danger',
      label: t('expiry.tomorrow'),
      absoluteDate,
      isUrgent: true,
    };
  }
  // `Math.ceil` so "2.4 days left" reads as "in 3 days" — never undercount.
  const daysLeft = Math.ceil(msLeft / MS_PER_DAY);
  const when = formatDistanceToNow(new Date(expiryMs), { addSuffix: true });
  return {
    tone: daysLeft <= WARNING_THRESHOLD_DAYS ? 'warning' : 'neutral',
    label: t('expiry.label', { when }),
    absoluteDate,
    isUrgent: daysLeft <= WARNING_THRESHOLD_DAYS,
  };
}

const TONE_CLASSES: Record<RecordingExpiryTone, string> = {
  neutral: 'bg-bg-tertiary text-text-secondary ring-1 ring-inset ring-border',
  warning:
    'bg-status-warning/10 text-status-warning ring-1 ring-inset ring-status-warning/40',
  danger:
    'bg-status-error/10 text-status-error ring-1 ring-inset ring-status-error/50',
};

/**
 * The "Auto-deletes …" chip / banner. Renders in every recording row
 * and on the detail page so a recording is never silently lost.
 */
export function RecordingExpiry({
  expiresAt,
  retentionDays,
  variant = 'inline',
  testId,
}: RecordingExpiryProps): JSX.Element {
  const t = useTranslations('recordings');
  const locale = useLocale();

  const state = useMemo<ExpiryState>(
    () => deriveExpiryState(expiresAt, Date.now(), t, locale),
    [expiresAt, t, locale],
  );

  const Icon = state.isUrgent ? AlertTriangle : Clock;
  const tooltip =
    expiresAt && state.absoluteDate
      ? t('expiry.warningTooltip', { date: state.absoluteDate })
      : retentionDays !== null
        ? t('expiry.retentionNote', { days: retentionDays })
        : undefined;

  return (
    <span
      data-testid={testId ?? 'recording-expiry'}
      data-tone={state.tone}
      title={tooltip}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full font-medium',
        variant === 'block' ? 'px-3 py-1 text-sm' : 'px-2.5 py-0.5 text-xs',
        TONE_CLASSES[state.tone],
      )}
    >
      <Icon
        aria-hidden
        className={variant === 'block' ? 'h-4 w-4' : 'h-3.5 w-3.5'}
      />
      <span>{state.label}</span>
    </span>
  );
}
