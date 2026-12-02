'use client';

import Link from 'next/link';
import { ArrowUpRight, TrendingUp, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { UsageKind, UsageSnapshotItem } from '@vewport/shared-types';
import { useUIStore } from '@/stores/uiStore';
import { useAuthStore } from '@/stores/authStore';
import { useFormatBytes } from '@/components/media/format';
import { getBillingUsage } from '@/lib/billing-usage-api';
import { useSoftwareRights } from '@/hooks/useBilling';

/**
 * A quota is "approaching" once it crosses this fill percentage. Below it the
 * user has comfortable headroom and we say nothing — the nudge must never nag.
 */
const NUDGE_FLOOR_PCT = 80;

/**
 * The 10%-wide band a percentage falls into, used for dismiss re-arming.
 * 80–89 → 80, 90–99 → 90. A banner dismissed at one band re-appears once usage
 * climbs into the next (a strictly higher band than the one it was dismissed
 * at). Kept simple on purpose: two bands inside the 80–99 nudge window.
 */
function bandFor(pct: number): number {
  return pct >= 90 ? 90 : 80;
}

/** The catalog suffix for a usage kind's copy (`title{Suffix}` / `body{Suffix}`). */
type UsageKindKey = 'Screens' | 'Storage';

function usageKindKey(kind: UsageKind): UsageKindKey {
  switch (kind) {
    case 'screens':
      return 'Screens';
    case 'storageBytes':
      return 'Storage';
    default: {
      const _exhaustive: never = kind;
      return 'Screens';
    }
  }
}

/**
 * Gentle, customer-friendly in-app expansion nudge.
 *
 * Mounted once in the dashboard layout (beside the upgrade-prompt host) so it
 * floats over any dashboard page. It shows ONLY when a metered quota is in the
 * 80–99% band with a finite (non-unlimited) limit — i.e. the customer has real
 * headroom-pressure but is NOT yet blocked. The copy is value-framed ("here's
 * how to add more when you need to"), links to /billing, and is DISMISSIBLE
 * per kind. It re-arms when usage climbs into a higher band (dismiss at 80–89%,
 * it returns at ≥ 90%). At ≥ 100% it stands down entirely — the existing hard
 * upgrade prompt owns the over-limit case. It never blocks any action.
 *
 * This OUTER component only does the cheap gating (auth + usage query + which
 * quota, if any, to nudge about). It deliberately calls NO `useTranslations`
 * itself so that, when nothing qualifies, it can render `null` without ever
 * needing an intl context — the localized markup lives entirely in the inner
 * {@link NudgeBanner}, mounted only once there is something to say.
 */
export function ApproachingLimitBanner(): JSX.Element | null {
  // Gate the network read on an authenticated org so the banner never fires a
  // request on the login/oauth chrome (where the dashboard layout can briefly
  // mount). The org-switch remount also re-keys this via activeOrgId.
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const accessToken = useAuthStore((s) => s.accessToken);
  const enabled = Boolean(activeOrgId) && Boolean(accessToken);
  const rights = useSoftwareRights();

  const dismissals = useUIStore((s) => s.approachingLimitDismissals);
  const dismiss = useUIStore((s) => s.dismissApproachingLimit);

  const { data } = useQuery({
    queryKey: ['billing', 'usage', activeOrgId],
    queryFn: getBillingUsage,
    enabled,
    // The nudge is ambient, not real-time. A 60s stale window keeps it cheap
    // while still reflecting a just-added screen/upload within a minute.
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    // A failed usage read must never surface an error UI — the nudge simply
    // does not appear. Retry once for a transient blip, then stay quiet.
    retry: 1,
  });

  if (!rights.data || rights.isError) return null;
  const local = rights.data.profile === 'self-deployed';
  const candidate = selectNudge(local ? data?.filter(item => item.kind === 'storageBytes') : data, dismissals ?? {});
  if (!candidate) return null;

  return (
    <NudgeBanner
      item={candidate}
      local={local}
      onDismiss={() => dismiss(candidate.kind, bandFor(candidate.pct))}
    />
  );
}

interface NudgeBannerProps {
  item: UsageSnapshotItem;
  onDismiss: () => void;
  local: boolean;
}

/**
 * Presentational half of the nudge — mounted only when there IS a quota to
 * nudge about, so its `useTranslations` / `useFormatBytes` (which itself needs
 * intl) only run when a banner is actually shown.
 */
function NudgeBanner({ item, onDismiss, local }: NudgeBannerProps): JSX.Element {
  const t = useTranslations('billing.approachingLimit');
  const tSoftware = useTranslations('billing.software');
  const formatBytes = useFormatBytes();

  const suffix = usageKindKey(item.kind);
  const currentLabel =
    item.kind === 'storageBytes' ? formatBytes(item.current) : String(item.current);
  const limitLabel =
    item.kind === 'storageBytes' ? formatBytes(item.limit) : String(item.limit);

  return (
    <div
      role="status"
      data-testid="approaching-limit-banner"
      data-kind={item.kind}
      className="fixed inset-x-0 bottom-4 z-40 mx-auto flex w-[min(36rem,calc(100%-2rem))] items-start gap-3 rounded-xl border border-[var(--accent)]/40 bg-bg-secondary p-4 shadow-lg"
    >
      <TrendingUp className="mt-0.5 h-5 w-5 shrink-0 text-accent-text" aria-hidden />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium text-text-primary">
          {local ? tSoftware('localNudgeTitle', { current: currentLabel, limit: limitLabel }) : t(`title${suffix}`, { current: currentLabel, limit: limitLabel })}
        </p>
        <p className="mt-0.5 text-text-secondary">{local ? tSoftware('storageGuidance') : t(`body${suffix}`)}</p>
        <Link
          href={local ? '/media' : '/billing'}
          className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent-text hover:underline"
          data-testid="approaching-limit-banner-cta"
        >
          {local ? tSoftware('manageStorage') : t('cta')}
          <ArrowUpRight className="h-4 w-4" aria-hidden />
        </Link>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('dismissAria')}
        data-testid="approaching-limit-banner-dismiss"
        className="-mr-1 -mt-1 flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md p-1 text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}

/**
 * Picks the single quota to nudge about (the most-full one in the 80–99% band
 * that hasn't been dismissed at the current-or-higher band). Returns null when
 * nothing qualifies. Kept pure so the band/dismiss logic is trivially testable
 * and the component body stays declarative.
 *
 * Selection rules, applied in order:
 *   1. finite limit only (unlimited quotas report pct 0 and are skipped);
 *   2. 80 ≤ pct < 100 (below = headroom, ≥ 100 = the hard prompt's job);
 *   3. not dismissed at a band ≥ the item's current band (re-arm on climb);
 *   4. among survivors, the highest pct wins (one banner at a time).
 */
function selectNudge(
  snapshot: readonly UsageSnapshotItem[] | undefined,
  dismissals: Record<string, number>,
): UsageSnapshotItem | null {
  if (!snapshot || snapshot.length === 0) return null;
  let best: UsageSnapshotItem | null = null;
  for (const item of snapshot) {
    if (!Number.isFinite(item.limit) || item.limit >= Number.MAX_SAFE_INTEGER) {
      continue;
    }
    if (item.pct < NUDGE_FLOOR_PCT || item.pct >= 100) continue;
    const dismissedBand = dismissals[item.kind];
    if (dismissedBand !== undefined && dismissedBand >= bandFor(item.pct)) {
      continue;
    }
    if (best === null || item.pct > best.pct) {
      best = item;
    }
  }
  return best;
}
