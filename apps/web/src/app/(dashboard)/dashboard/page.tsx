'use client';

import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CalendarPlus,
  Check,
  Circle,
  HardDrive,
  Lightbulb,
  Monitor,
  Palette,
  Radio,
  Upload,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { ScreenStatus, type FeatureUsage } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { useStorageUsage } from '@/stores/mediaStore';
import { useScreenStatsQuery } from '@/hooks/useScreens';
import {
  useDashboardOnboardingCounts,
  useDashboardOverview,
  useErroredScreensQuery,
  type OnboardingCounts,
} from '@/hooks/useDashboardOverview';
import { PageHeader } from '@/components/shared/PageHeader';
import { useFeatureUsage } from '@/hooks/useOnboarding';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/shared/card';
import { StorageUsageRing } from '@/components/media/StorageUsageRing';
import { formatBytes, formatByteLimit } from '@/components/media/format';
import { SampleContentBanner } from '@/components/onboarding/SampleContentBanner';
import { cn } from '@/lib/utils';

interface StatCardProps {
  label: string;
  value: string;
  icon: LucideIcon;
  accentClassName: string;
  /** Optional one-line breakdown shown under the headline value —
   *  e.g. "3 in video walls" so a sub-figure stays visible without
   *  inflating or hiding inside the grand total. */
  subValue?: string;
  /** When provided, the card becomes a clickable link to this route. */
  href?: string;
  /** Screen-reader hint for the link wrapper. */
  hrefAriaLabel?: string;
}

function StatCard({ label, value, icon: Icon, accentClassName, subValue, href, hrefAriaLabel }: StatCardProps): JSX.Element {
  const card = (
    <Card className="h-full p-4 sm:p-6" interactive={!!href}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-text-secondary sm:text-sm sm:normal-case sm:tracking-normal">{label}</p>
          <p className="mt-1.5 font-display text-2xl font-bold leading-tight text-text-primary sm:mt-2 lg:text-3xl">{value}</p>
          {subValue ? (
            <p className="mt-1 truncate text-xs text-text-tertiary">{subValue}</p>
          ) : null}
        </div>
        <div
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-md sm:h-10 sm:w-10',
            accentClassName,
          )}
        >
          <Icon className="h-[1.125rem] w-[1.125rem] sm:h-5 sm:w-5" />
        </div>
      </div>
    </Card>
  );
  if (!href) return card;
  return (
    <Link
      href={href}
      aria-label={hrefAriaLabel ? label + ': ' + hrefAriaLabel : label}
      className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface-0)]"
    >
      {card}
    </Link>
  );
}

function StorageStatCard({ usage, href, hrefAriaLabel }: { usage: ReturnType<typeof useStorageUsage>; href?: string; hrefAriaLabel?: string }): JSX.Element {
  const t = useTranslations('dashboard');
  const card = (
    <Card className="h-full p-4 sm:p-6" interactive={!!href}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium uppercase tracking-wide text-text-secondary sm:text-sm sm:normal-case sm:tracking-normal">{t('metrics.storage')}</p>
          <p className="mt-1.5 font-display text-2xl font-bold leading-tight text-text-primary sm:mt-2 lg:text-3xl">
            {usage ? formatBytes(usage.usedBytes) : '—'}
          </p>
          <p className="mt-1 text-xs text-text-tertiary">
            {t('metrics.storageOf', { limit: usage ? formatByteLimit(usage.limitBytes, t('metrics.unlimited')) : '—' })}
          </p>
        </div>
        {usage ? (
          <StorageUsageRing usage={usage} size={44} showLabel={false} className="h-11 w-11 shrink-0 sm:hidden" />
        ) : (
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[color:var(--info-500)]/10 text-[color:var(--info-500)] sm:h-10 sm:w-10">
            <HardDrive aria-hidden className="h-[1.125rem] w-[1.125rem] sm:h-5 sm:w-5" />
          </div>
        )}
        {usage ? (
          <StorageUsageRing usage={usage} showLabel={false} className="h-14 w-14 hidden shrink-0 sm:block" />
        ) : null}
      </div>
    </Card>
  );
  if (!href) return card;
  return (
    <Link
      href={href}
      aria-label={hrefAriaLabel ? t('metrics.storage') + ': ' + hrefAriaLabel : t('ariaStorage')}
      className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface-0)]"
    >
      {card}
    </Link>
  );
}

interface QuickAction {
  href: string;
  /** Translation key under `dashboard.quickActions.*`. */
  labelKey: 'pairScreen' | 'newDesign' | 'uploadMedia' | 'schedule';
  icon: LucideIcon;
}

const QUICK_ACTIONS: ReadonlyArray<QuickAction> = [
  { href: '/screens', labelKey: 'pairScreen', icon: Monitor },
  { href: '/designs', labelKey: 'newDesign', icon: Palette },
  { href: '/media', labelKey: 'uploadMedia', icon: Upload },
  { href: '/schedules', labelKey: 'schedule', icon: CalendarPlus },
];

function QuickActions(): JSX.Element {
  const t = useTranslations('dashboard');
  return (
    <nav
      aria-label={t('ariaQuickActions')}
      className="mt-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap"
    >
      {QUICK_ACTIONS.map(({ href, labelKey, icon: Icon }) => (
        <Link
          key={href}
          href={href}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-1)] px-3 py-1.5 text-xs font-medium text-[color:var(--text-2)] transition-colors hover:border-[color:var(--border-2)] hover:text-[color:var(--text-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] max-lg:h-11 sm:text-sm"
        >
          <Icon aria-hidden className="h-3.5 w-3.5" />
          <span>{t(`quickActions.${labelKey}`)}</span>
        </Link>
      ))}
    </nav>
  );
}

/** Translation key + interpolation params, resolved by `NeedsAttention`
 *  via `t(messageKey, messageParams)`. Keeps `buildAttentionItems`
 *  pure (no `t` dependency) so it can run in a `useMemo` without
 *  re-running on locale change unless the underlying data changes. */
type AttentionMessageKey =
  | 'screenError'
  | 'screenErrorGeneric'
  | 'screensErrorOverflow'
  | 'storageCritical'
  | 'storageWarning';

type AttentionCtaKey = 'ctaOpen' | 'ctaReviewAll' | 'ctaManage';

interface AttentionItem {
  key: string;
  icon: LucideIcon;
  messageKey: AttentionMessageKey;
  messageParams?: Record<string, string | number>;
  href: string;
  ctaKey: AttentionCtaKey;
  severity: 'warning' | 'critical';
}

interface ScreenLike {
  id?: string;
  slug?: string;
  name?: string;
  status?: ScreenStatus | string;
}

function buildAttentionItems(
  screens: ReadonlyArray<ScreenLike>,
  usage: ReturnType<typeof useStorageUsage>,
  erroredTotal: number,
): ReadonlyArray<AttentionItem> {
  const items: AttentionItem[] = [];

  // One row per errored screen, each deep-linking to its own detail page.
  // Cap at MAX_ERROR_ITEMS so a fleet meltdown doesn't bury the rest of the
  // dashboard; the overflow row routes to the screens list (which has its
  // own ERROR-status filter chip). `screens` is the small errored page the
  // dashboard fetched (already ERROR-filtered server-side); `erroredTotal` is
  // the fleet-wide error count used for the overflow line so it stays accurate
  // even though only a few rows were loaded.
  const MAX_ERROR_ITEMS = 5;
  const errored = screens.filter((s) => s.status === ScreenStatus.ERROR);
  const shown = errored.slice(0, MAX_ERROR_ITEMS);
  shown.forEach((s) => {
    items.push({
      key: 'screen-error-' + (s.id ?? s.name ?? Math.random().toString(36).slice(2)),
      icon: AlertTriangle,
      messageKey: s.name ? 'screenError' : 'screenErrorGeneric',
      messageParams: s.name ? { name: s.name } : undefined,
      href: s.slug ? '/screens/' + s.slug : s.id ? '/screens/' + s.id : '/screens',
      ctaKey: 'ctaOpen',
      severity: 'critical',
    });
  });
  const overflow = erroredTotal - shown.length;
  if (overflow > 0) {
    items.push({
      key: 'screens-error-overflow',
      icon: AlertTriangle,
      messageKey: 'screensErrorOverflow',
      messageParams: { count: overflow },
      href: '/screens',
      ctaKey: 'ctaReviewAll',
      severity: 'critical',
    });
  }

  if (usage && usage.limitBytes > 0) {
    const pct = (usage.usedBytes / usage.limitBytes) * 100;
    if (pct >= 95) {
      items.push({
        key: 'storage-critical',
        icon: HardDrive,
        messageKey: 'storageCritical',
        messageParams: { pct: Math.round(pct) },
        href: '/media',
        ctaKey: 'ctaManage',
        severity: 'critical',
      });
    } else if (pct >= 80) {
      items.push({
        key: 'storage-warning',
        icon: HardDrive,
        messageKey: 'storageWarning',
        messageParams: { pct: Math.round(pct) },
        href: '/media',
        ctaKey: 'ctaManage',
        severity: 'warning',
      });
    }
  }

  return items;
}

function NeedsAttention({ items }: { items: ReadonlyArray<AttentionItem> }): JSX.Element | null {
  const t = useTranslations('dashboard.attention');
  if (items.length === 0) return null;
  return (
    <section aria-label={t('title')} className="mt-6">
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-secondary sm:text-sm sm:normal-case sm:tracking-normal">
        {t('title')}
      </h2>
      <ul className="space-y-2">
        {items.map((item) => {
          const Icon = item.icon;
          const tone =
            item.severity === 'critical'
              ? 'border-[color:color-mix(in_oklch,var(--danger)_40%,transparent)] bg-[color:var(--tone-error-bg)] text-[color:var(--tone-error-fg)]'
              : 'border-status-warning/40 bg-status-warning/5 text-status-warning';
          return (
            <li key={item.key}>
              <Link
                href={item.href}
                className={cn(
                  'flex items-center justify-between gap-3 rounded-md border px-3 py-2.5 transition-colors hover:bg-[color:var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
                  tone,
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon aria-hidden className="h-4 w-4 shrink-0" />
                  <span className="truncate text-sm font-medium text-text-primary">
                    {t(item.messageKey, item.messageParams)}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-text-secondary">
                  {t(item.ctaKey)}
                  <ArrowRight aria-hidden className="h-3.5 w-3.5" />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type NextStepPillarKey = 'pillarCreate' | 'pillarPublish';
type NextStepTitleKey =
  | 'stepDesignTitle'
  | 'stepCompositionTitle'
  | 'stepPlaylistTitle'
  | 'stepScreenTitle'
  | 'stepScheduleTitle';
type NextStepPluralKey =
  | 'statusDesigns'
  | 'statusCompositions'
  | 'statusPlaylists'
  | 'statusScreens'
  | 'statusSchedules';

interface NextStep {
  key: 'design' | 'composition' | 'playlist' | 'screen' | 'schedule';
  pillarKey: NextStepPillarKey;
  titleKey: NextStepTitleKey;
  href: string;
  complete: boolean;
  /** Plural-form key under `dashboard.next.*` used together with
   *  `count` via `t(pluralKey, { count })` — see catalog for ICU
   *  `plural` shape. Use `statusNotYet` when `count <= 0`. */
  pluralKey: NextStepPluralKey;
  count: number;
}

function buildSteps(counts: OnboardingCounts): NextStep[] {
  const designs = counts.designs ?? 0;
  const compositions = counts.compositions ?? 0;
  const playlists = counts.playlists ?? 0;
  const screens = counts.screens ?? 0;
  const schedules = counts.schedules ?? 0;

  return [
    {
      key: 'design',
      pillarKey: 'pillarCreate',
      titleKey: 'stepDesignTitle',
      href: '/designs',
      complete: designs > 0,
      pluralKey: 'statusDesigns',
      count: designs,
    },
    {
      key: 'composition',
      pillarKey: 'pillarCreate',
      titleKey: 'stepCompositionTitle',
      href: '/compositions',
      complete: compositions > 0,
      pluralKey: 'statusCompositions',
      count: compositions,
    },
    {
      key: 'playlist',
      pillarKey: 'pillarCreate',
      titleKey: 'stepPlaylistTitle',
      href: '/playlists',
      complete: playlists > 0,
      pluralKey: 'statusPlaylists',
      count: playlists,
    },
    {
      key: 'screen',
      pillarKey: 'pillarPublish',
      titleKey: 'stepScreenTitle',
      href: '/screens',
      complete: screens > 0,
      pluralKey: 'statusScreens',
      count: screens,
    },
    {
      key: 'schedule',
      pillarKey: 'pillarPublish',
      titleKey: 'stepScheduleTitle',
      href: '/schedules',
      complete: schedules > 0,
      pluralKey: 'statusSchedules',
      count: schedules,
    },
  ];
}

function NextStepRow({ step }: { step: NextStep }): JSX.Element {
  const t = useTranslations('dashboard.next');
  const Icon = step.complete ? Check : Circle;
  const status =
    step.count <= 0 ? t('statusNotYet') : t(step.pluralKey, { count: step.count });
  return (
    <li>
      <Link
        href={step.href}
        className={cn(
          'group -mx-3 flex items-center gap-3 rounded-md px-3 py-3 transition-colors',
          'hover:bg-[color:color-mix(in_oklch,var(--surface-2)_55%,transparent)]',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
        )}
      >
        <span
          aria-hidden
          className={cn(
            'flex h-6 w-6 shrink-0 items-center justify-center rounded-full border',
            step.complete
              ? 'border-transparent bg-[color:var(--success-500)] text-white'
              : 'border-[color:var(--border-2)] bg-[color:var(--surface-2)] text-[color:var(--text-3)]',
          )}
        >
          <Icon className="h-3.5 w-3.5" strokeWidth={step.complete ? 3 : 1.5} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
          <span
            className={cn(
              'flex min-w-0 items-baseline gap-2 text-sm font-medium',
              step.complete ? 'text-[color:var(--text-2)]' : 'text-[color:var(--text-1)]',
            )}
          >
            <span className="shrink-0 text-3xs font-semibold uppercase tracking-wider text-[color:var(--text-3)]">
              {t(step.pillarKey)}
            </span>
            <span className={cn('block truncate', step.complete && 'line-through decoration-[color:var(--text-3)] decoration-1')}>
              {t(step.titleKey)}
            </span>
          </span>
          <span
            className={cn(
              'shrink-0 text-xs sm:ml-auto',
              step.complete ? 'text-[color:var(--text-3)]' : 'text-[color:var(--text-2)]',
            )}
          >
            {status}
          </span>
        </div>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 text-xs font-medium',
            step.complete
              ? 'text-[color:var(--text-3)] group-hover:text-[color:var(--text-2)]'
              : 'text-[color:var(--tone-brand-fg)] group-hover:underline',
          )}
        >
          {step.complete ? t('open') : t('start')}
          <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
        </span>
      </Link>
    </li>
  );
}

function NextStepsSkeleton(): JSX.Element {
  const t = useTranslations('dashboard.next');
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{t('title')}</CardTitle>
        <CardDescription>{t('loadingProgress')}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="h-1.5 w-full rounded-full bg-[color:var(--surface-2)]" aria-hidden />
        <ul className="divide-y divide-[color:var(--border-1)]">
          {Array.from({ length: 4 }).map((_, i) => (
            <li key={i} className="flex items-center gap-3 py-3">
              <span className="h-6 w-6 shrink-0 rounded-full bg-[color:var(--surface-2)] animate-pulse" />
              <span className="h-3 flex-1 rounded bg-[color:var(--surface-2)] animate-pulse" />
              <span className="h-3 w-12 shrink-0 rounded bg-[color:var(--surface-2)] animate-pulse" />
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

type AllDoneTipTextKey =
  | 'tipGroupScreens'
  | 'tipScheduling'
  | 'tipAnimations'
  | 'tipAnalytics';
type AllDoneTipCtaKey =
  | 'ctaOpenScreens'
  | 'ctaOpenSchedules'
  | 'ctaOpenDesigner'
  | 'ctaOpenAnalytics';

/**
 * Each tip teaches ONE optional feature, and declares how to tell whether the
 * org already uses it. A tip whose feature is in use is not shown — advertising
 * scheduling to someone who schedules daily is noise, and noise trains people
 * to ignore the tip surface entirely.
 *
 * `unusedWhen` returns true while the feature is still worth teaching. Usage
 * comes from `useFeatureUsage()` (cheap server-side existence probes) because
 * the client cannot answer some of these on its own — the designs list omits
 * `animationData` by design, so "has any animated design" is not derivable here.
 *
 * `tipAnalytics` has no usage signal: opening a report is not persisted
 * anywhere, and inventing per-user view tracking purely to hide a tip is not
 * worth the write path. It is therefore the deliberate fallback — the tip shown
 * when every other feature is already in use, so the card still says something
 * rather than rendering an empty box.
 */
const ALL_DONE_TIPS: ReadonlyArray<{
  textKey: AllDoneTipTextKey;
  href: string;
  ctaKey: AllDoneTipCtaKey;
  unusedWhen: (usage: FeatureUsage) => boolean;
}> = [
  {
    textKey: 'tipGroupScreens',
    href: '/screens',
    ctaKey: 'ctaOpenScreens',
    unusedWhen: (u) => !u.screenGroups,
  },
  {
    textKey: 'tipScheduling',
    href: '/schedules',
    ctaKey: 'ctaOpenSchedules',
    unusedWhen: (u) => !u.schedules,
  },
  {
    textKey: 'tipAnimations',
    href: '/designs',
    ctaKey: 'ctaOpenDesigner',
    unusedWhen: (u) => !u.animations,
  },
  {
    textKey: 'tipAnalytics',
    href: '/analytics',
    ctaKey: 'ctaOpenAnalytics',
    unusedWhen: () => true,
  },
];

function AllDoneCard(): JSX.Element {
  const t = useTranslations('dashboard.allDone');
  const { data: usage } = useFeatureUsage();
  // Only tips for features this org has NOT adopted yet. While usage is still
  // loading we show no tip rather than guessing — a tip that appears and then
  // vanishes a moment later is worse than one that arrives a beat late.
  const tip = useMemo(() => {
    if (!usage) return null;
    const candidates = ALL_DONE_TIPS.filter((c) => c.unusedWhen(usage));
    return candidates[0] ?? null;
  }, [usage]);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      {tip ? (
        <CardContent>
          <div
            className="flex items-start gap-3 rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] p-3"
            data-testid={'dashboard-tip-' + tip.textKey}
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[color:var(--accent-soft)] text-[color:var(--tone-brand-fg)]">
              <Lightbulb className="h-3.5 w-3.5" />
            </span>
            <p className="min-w-0 flex-1 text-sm text-[color:var(--text-2)]">{t(tip.textKey)}</p>
            <Link
              href={tip.href}
              // A discrete CTA, not a link inside prose, so the 44px floor
              // applies below `lg` (MOBILE.md §3). It measured 100x18.
              className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[color:var(--tone-brand-fg)] hover:underline max-lg:min-h-11 max-lg:px-2"
            >
              {t(tip.ctaKey)}
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </CardContent>
      ) : null}
    </Card>
  );
}

function NextSteps(): JSX.Element {
  const t = useTranslations('dashboard.next');
  const tRoot = useTranslations('dashboard');
  const { data: counts, isPending } = useDashboardOnboardingCounts();

  // The onboarding probes individually soft-fail to `null`, so a resolved
  // query always yields a usable (possibly partial) `OnboardingCounts`. Show
  // the skeleton only while the query is genuinely pending (or disabled, e.g.
  // before an org is active — `isPending` is true with no data then too).
  if (isPending || !counts) return <NextStepsSkeleton />;

  const steps = buildSteps(counts);
  const completed = steps.filter((s) => s.complete).length;
  const total = steps.length;
  const pct = Math.round((completed / total) * 100);
  const allDone = completed === total;

  if (allDone) return <AllDoneCard />;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle as="h2">{t('title')}</CardTitle>
          <span
            className="shrink-0 text-xs font-medium text-[color:var(--text-2)]"
            aria-live="polite"
          >
            {t('progress', { completed, total })}
          </span>
        </div>
        <div
          className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[color:var(--surface-2)]"
          role="progressbar"
          aria-valuenow={completed}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-label={tRoot('ariaOnboardingProgress')}
        >
          <div
            className="h-full rounded-full bg-[color:var(--accent)] transition-[width] duration-500"
            style={{ width: pct + '%' }}
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-0">
        <ul className="divide-y divide-[color:var(--border-1)]">
          {steps.map((step) => (
            <NextStepRow key={step.key} step={step} />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

export default function DashboardPage(): JSX.Element {
  const t = useTranslations('dashboard');
  const user = useAuthStore((state) => state.user);
  const firstName = user?.firstName?.trim() || t('youFallback');
  const usage = useStorageUsage();
  // Fleet-wide counters from the grouped stats endpoint (no rows transferred),
  // so the cards + "needs attention" stay accurate at any fleet size. The
  // errored-screen rows come from a small dedicated page; the overflow line
  // uses the fleet-wide error total.
  const statsAll = useScreenStatsQuery();
  const erroredQuery = useErroredScreensQuery();
  const total = statsAll.data?.total ?? 0;
  const online = statsAll.data?.online ?? 0;
  const onlinePct = total === 0 ? 0 : Math.round((online / total) * 100);
  const erroredTotal = statsAll.data?.error ?? 0;
  const attentionItems = useMemo(
    () => buildAttentionItems(erroredQuery.data ?? [], usage, erroredTotal),
    [erroredQuery.data, usage, erroredTotal],
  );
  // Paired displays are the plan-quota basis (org-wide) — this is what
  // "consumes your plan", so it's the Screens headline. Created-but-unpaired
  // drafts sit in the "pool"
  // (total − paired) and are surfaced as context, not as the headline number.
  const paired = statsAll.data?.paired ?? 0;
  const pool = Math.max(total - paired, 0);

  // Fires the screens + storage owning-cluster queries (which seed
  // `screensStore` / `mediaStore` — the live render source the selectors
  // above read, including socket patches) plus the analytics roll-up this
  // cluster owns. Replaces the hand-rolled `useEffect` + `Promise.all` fetch
  // that used to write the shared stores directly. The dashboard itself
  // writes no shared store; org-switch invalidation is automatic since every
  // key embeds the active org id and the layout calls `queryClient.clear()`.
  const { statsQuery } = useDashboardOverview();

  const screensValue = String(paired);
  const onlineValue =
    total === 0
      ? '—'
      : t('metrics.onlineValue', { online, total, percent: onlinePct });
  const analyticsStats = statsQuery.data;
  const playsTodayValue = analyticsStats ? String(analyticsStats.playsToday) : '—';

  return (
    <div className="mx-auto w-full max-w-6xl">
      <PageHeader
        title={t('welcomeBack', { name: firstName })}
        description={t('snapshot')}
      />

      <SampleContentBanner />

      <QuickActions />

      <section aria-label={t('ariaKeyMetrics')} className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 md:gap-6 2xl:grid-cols-4">
        <StatCard
          label={t('metrics.screens')}
          value={screensValue}
          subValue={
            total > paired
              ? t('metrics.screensPoolBreakdown', { total, pool })
              : undefined
          }
          icon={Monitor}
          accentClassName="bg-accent-primary-muted text-accent-primary"
          href="/screens"
          hrefAriaLabel={t('metrics.viewAllScreens')}
        />
        <StorageStatCard usage={usage} href="/media" hrefAriaLabel={t('metrics.manageMediaLibrary')} />
        <StatCard
          label={t('metrics.onlineNow')}
          value={onlineValue}
          icon={Radio}
          accentClassName="bg-status-success/10 text-status-success"
          href="/screens"
          hrefAriaLabel={t('metrics.viewScreenStatuses')}
        />
        <StatCard
          label={t('metrics.playsToday')}
          value={playsTodayValue}
          icon={Activity}
          accentClassName="bg-[color:var(--info-500)]/10 text-[color:var(--info-500)]"
          href="/analytics"
          hrefAriaLabel={t('metrics.viewAnalytics')}
        />
      </section>

      <NeedsAttention items={attentionItems} />

      <section aria-label={t('ariaNextSteps')} className="mt-8 max-w-3xl">
        <NextSteps />
      </section>
    </div>
  );
}
