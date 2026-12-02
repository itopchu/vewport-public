'use client';

import { useTranslations } from 'next-intl';
import { ScreenStatus } from '@vewport/shared-types';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { cn } from '@/lib/utils';
import { useFormatRelativeTime } from './useFormatRelativeTime';

interface StatusBadgeProps {
  status: ScreenStatus;
  lastSeenAt?: string | null;
  className?: string;
  /**
   * When provided, the badge renders as a button that calls the handler
   * with this status — used by the screens list to make chips filter
   * the page (mirrors /media tag-chip behaviour). When omitted, the
   * badge stays a passive span so other call sites are unchanged.
   */
  onClick?: (status: ScreenStatus) => void;
  /**
   * When the screen is operator-disabled (`enabled === false`), the badge
   * shows a neutral "Disabled" pill INSTEAD of the live heartbeat status —
   * so a disabled screen never reads as "Online". The live status is
   * heartbeat-driven and would otherwise stay green until the grace window
   * expires, which is exactly the "disabling doesn't take effect" report.
   */
  disabled?: boolean;
}

interface StatusVisual {
  /** Catalog key under `screens.statusBadge` for the visible label. */
  labelKey: 'online' | 'offline' | 'pairing' | 'error';
  /**
   * Catalog key under `screens.statusBadge` for the per-status filter
   * aria-label — rephrased so the button reads "Filter by online"
   * without a runtime `.toLowerCase()` on a translated string (which
   * is unsafe across locales).
   */
  filterAriaKey:
    | 'filterAriaOnline'
    | 'filterAriaOffline'
    | 'filterAriaPairing'
    | 'filterAriaError';
  tone: BadgeTone;
  /**
   * Whether the leading dot should pulse. Maps to a `ping` ring that
   * sits behind the solid 500-weight dot the <Badge> already renders.
   */
  pulsing: boolean;
}

const STATUS_VISUALS: Record<ScreenStatus, StatusVisual> = {
  [ScreenStatus.ONLINE]: {
    labelKey: 'online',
    filterAriaKey: 'filterAriaOnline',
    tone: 'success',
    pulsing: true,
  },
  [ScreenStatus.OFFLINE]: {
    labelKey: 'offline',
    filterAriaKey: 'filterAriaOffline',
    tone: 'neutral',
    pulsing: false,
  },
  [ScreenStatus.PAIRING]: {
    labelKey: 'pairing',
    filterAriaKey: 'filterAriaPairing',
    tone: 'warning',
    pulsing: true,
  },
  [ScreenStatus.ERROR]: {
    labelKey: 'error',
    filterAriaKey: 'filterAriaError',
    tone: 'error',
    pulsing: false,
  },
};

const TONE_DOT_BG: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--neutral-500)]',
  brand: 'bg-[var(--brand-500)]',
  success: 'bg-[var(--success-500)]',
  warning: 'bg-[var(--warning-500)]',
  error: 'bg-[var(--error-500)]',
  info: 'bg-[var(--info-500)]',
};

/**
 * Pulsing dot variant — used by ONLINE / PAIRING to keep the live-feed
 * affordance the previous bespoke StatusBadge had. Non-pulsing states
 * fall back to the plain `dot` prop on <Badge>.
 */
function PulsingDot({ tone }: { tone: BadgeTone }): JSX.Element {
  const dotBg = TONE_DOT_BG[tone];
  return (
    <span className="relative inline-flex h-1.5 w-1.5">
      <span
        className={cn(
          'absolute inset-0 animate-ping rounded-full opacity-75',
          dotBg,
        )}
      />
      <span
        className={cn(
          'relative inline-flex h-1.5 w-1.5 rounded-full',
          dotBg,
        )}
      />
    </span>
  );
}

export function StatusBadge({
  status,
  lastSeenAt,
  className,
  onClick,
  disabled,
}: StatusBadgeProps): JSX.Element {
  const t = useTranslations('screens.statusBadge');
  const formatRelativeTime = useFormatRelativeTime();

  // Operator-disabled wins over the live heartbeat status: a screen the
  // operator switched off must never read "Online" while its grace window
  // ticks down. Render a passive neutral pill (not a status filter button).
  if (disabled) {
    return (
      <span
        className={cn('inline-flex items-center gap-2', className)}
        data-testid="status-badge"
        data-status="disabled"
      >
        <Badge tone="neutral" size="sm" dot>
          {t('disabled')}
        </Badge>
      </span>
    );
  }

  const visual = STATUS_VISUALS[status];
  const label = t(visual.labelKey);

  const badge = (
    <Badge
      tone={visual.tone}
      size="sm"
      dot={!visual.pulsing}
      icon={visual.pulsing ? <PulsingDot tone={visual.tone} /> : undefined}
    >
      {label}
    </Badge>
  );

  // Interactive form: the badge is a button that filters the page by
  // this status. Stops propagation so the row's parent <Link> doesn't
  // also fire (would navigate to the screen detail).
  if (onClick) {
    return (
      <span
        className={cn('inline-flex items-center gap-2', className)}
        data-testid="status-badge"
        data-status={status}
      >
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onClick(status);
          }}
          aria-label={t(visual.filterAriaKey)}
          // The badge glyph stays its dense size; the hit-box gets the 44px
          // touch floor below `lg` (MOBILE.md §3 — grow padding, not the glyph).
          className="rounded-full outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
          data-testid="status-badge-button"
        >
          {badge}
        </button>
        {lastSeenAt && (
          <span className="text-xs text-text-tertiary">
            {formatRelativeTime(lastSeenAt)}
          </span>
        )}
      </span>
    );
  }

  return (
    <span
      className={cn('inline-flex items-center gap-2', className)}
      data-testid="status-badge"
      data-status={status}
    >
      {badge}
      {lastSeenAt && (
        <span className="text-xs text-text-tertiary">
          {formatRelativeTime(lastSeenAt)}
        </span>
      )}
    </span>
  );
}
