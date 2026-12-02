'use client';

/**
 * Referrals dashboard page.
 *
 * NOTE ON COPY: strings here are English literals on purpose. The dashboard's
 * SUPER-set i18n catalog (apps/web/messages/*.json) is owned + translated in a
 * separate workstream; this feature ships English-first and gets folded into
 * the catalog there. Do not hand-translate inline — add keys upstream.
 *
 * Owner/admin-only read surface (the API enforces the role): shows the org's
 * own share code + copy-able link, the referrals it has made with each one's
 * reward status, the rewarded-vs-cap counter, and an honest plain-language
 * explainer of exactly when a reward is granted (real activation — a screen
 * actually going live — not just a signup).
 */

import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Gift,
  Link as LinkIcon,
  Share2,
  Users,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { notify } from '@/lib/notify';
import {
  ReferralStatus,
  type ReferralReward,
  type ReferralState,
  type ReferralSummary,
} from '@vewport/shared-types';
import type { BadgeTone } from '@/components/shared/badge';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shared/card';
import { redirect } from 'next/navigation';
import { formatErrorMessage } from '@/lib/utils';
import { getReferralState } from '@/lib/referrals-api';
import { env } from '@/lib/env';
import { useDateFormatter } from '@/hooks/useDateFormatter';

/** Human label + badge tone for each referral lifecycle state. */
const STATUS_META: Record<ReferralStatus, { label: string; tone: BadgeTone }> = {
  [ReferralStatus.PENDING]: { label: 'Invited', tone: 'neutral' },
  [ReferralStatus.QUALIFIED]: { label: 'Activated', tone: 'info' },
  [ReferralStatus.REWARDED]: { label: 'Rewarded', tone: 'success' },
  [ReferralStatus.VOID]: { label: 'Not eligible', tone: 'warning' },
};

/** Plain-language description of a granted reward (for the list rows). */
function describeReward(reward: ReferralReward): string {
  if (reward.kind === 'free_period_months') {
    return reward.amount === 1
      ? '+1 free month'
      : '+' + reward.amount + ' free months';
  }
  // `storage_mb` amounts are MB (repo convention: 1 GB = 1000 MB, matching
  // the plan-limit math). Whole-GB grants render cleanly; anything else
  // falls back to MB.
  const gb = reward.amount / 1000;
  return Number.isInteger(gb)
    ? '+' + gb + ' GB storage'
    : '+' + reward.amount + ' MB storage';
}

/**
 * Route guard: the referral program is DARK by default (see env.referralsEnabled).
 * A direct visit / stale bookmark to /referrals bounces to the dashboard until
 * NEXT_PUBLIC_REFERRALS_ENABLED is set. Kept as a thin wrapper so the data
 * component below calls its hooks unconditionally (rules-of-hooks safe).
 */
export default function ReferralsPage(): JSX.Element {
  if (!env.referralsEnabled) {
    redirect('/dashboard');
  }
  return <ReferralsDashboard />;
}

function ReferralsDashboard(): JSX.Element {
  const { data, isLoading, error, refetch, isRefetching } = useQuery<
    ReferralState,
    Error
  >({
    queryKey: ['referrals'],
    queryFn: getReferralState,
    staleTime: 60_000,
  });

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-6 md:p-8">
      <header className="flex flex-col gap-1">
        <h1 className="font-display text-2xl font-bold text-text-primary">
          Referrals
        </h1>
        <p className="text-sm text-text-secondary">
          Invite a colleague to Vewport. When they get their first screen live,
          you both get a reward — no catch.
        </p>
      </header>

      {isLoading ? (
        <ReferralsSkeleton />
      ) : error ? (
        <Card>
          <CardContent className="flex flex-col items-start gap-3 py-6">
            <p className="text-sm text-[color:var(--danger)]">
              Couldn&apos;t load your referral details: {formatErrorMessage(error)}
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                void refetch();
              }}
              disabled={isRefetching}
            >
              {isRefetching ? 'Retrying…' : 'Retry'}
            </Button>
          </CardContent>
        </Card>
      ) : data ? (
        <ReferralsContent state={data} />
      ) : null}
    </div>
  );
}

function ReferralsContent({ state }: { state: ReferralState }): JSX.Element {
  const atCap = state.maxRewards > 0 && state.rewardedCount >= state.maxRewards;
  const { formatDate } = useDateFormatter();

  return (
    <div className="flex flex-col gap-6">
      <ShareCard
        code={state.code}
        shareUrl={state.shareUrl}
        rewardedCount={state.rewardedCount}
        maxRewards={state.maxRewards}
        atCap={atCap}
      />
      <HowItWorksCard />
      <ReferralListCard referrals={state.referrals} formatDate={formatDate} />
    </div>
  );
}

function ShareCard({
  code,
  shareUrl,
  rewardedCount,
  maxRewards,
  atCap,
}: {
  code: string;
  shareUrl: string;
  rewardedCount: number;
  maxRewards: number;
  atCap: boolean;
}): JSX.Element {
  const [copiedField, setCopiedField] = useState<'code' | 'link' | null>(null);

  const copy = async (value: string, field: 'code' | 'link'): Promise<void> => {
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard unavailable in this browser');
      }
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1500);
      notify.success(field === 'code' ? 'Code copied' : 'Link copied');
    } catch (err: unknown) {
      notify.error('Copy failed: ' + formatErrorMessage(err));
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start gap-3">
          <Share2
            className="mt-0.5 h-6 w-6 shrink-0 text-[var(--accent)]"
            aria-hidden
          />
          <div className="min-w-0">
            <CardTitle>Your invite link</CardTitle>
            <CardDescription>
              Share this link or code with a colleague. We&apos;ll connect their
              signup to your workspace automatically.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {/* Share link */}
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="referral-link"
            className="text-xs font-medium uppercase tracking-wide text-text-tertiary"
          >
            Share link
          </label>
          <div className="flex items-center gap-2 rounded-md border border-border bg-bg-elevated px-3 py-2">
            <LinkIcon
              className="h-4 w-4 shrink-0 text-text-tertiary"
              aria-hidden
            />
            <input
              id="referral-link"
              readOnly
              value={shareUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 truncate bg-transparent font-mono text-sm text-text-primary outline-none"
            />
            <button
              type="button"
              onClick={() => {
                void copy(shareUrl, 'link');
              }}
              aria-label="Copy share link"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
            >
              {copiedField === 'link' ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Bare code + reward counter */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
              Referral code
            </span>
            <button
              type="button"
              onClick={() => {
                void copy(code, 'code');
              }}
              aria-label={'Copy referral code ' + code}
              className="inline-flex items-center gap-2 rounded-md border border-border bg-bg-elevated px-3 py-1.5 font-mono text-base font-semibold tracking-[0.12em] text-text-primary transition-colors hover:border-accent-primary"
            >
              {code}
              {copiedField === 'code' ? (
                <Check className="h-3.5 w-3.5 text-status-success" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-text-tertiary" />
              )}
            </button>
          </div>

          <div className="flex flex-col items-end gap-1">
            <span className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
              Rewards earned
            </span>
            <span className="font-display text-lg font-semibold text-text-primary">
              {rewardedCount}
              <span className="text-sm font-normal text-text-tertiary">
                {' '}
                / {maxRewards}
              </span>
            </span>
          </div>
        </div>

        {atCap ? (
          <div className="rounded-md border border-border bg-bg-tertiary px-3 py-2 text-xs text-text-secondary">
            You&apos;ve reached the {maxRewards}-reward cap for this program —
            thank you for spreading the word. New invites are still tracked
            below.
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function HowItWorksCard(): JSX.Element {
  const steps: ReadonlyArray<{ icon: typeof Share2; title: string; body: string }> = [
    {
      icon: Share2,
      title: 'Share your link',
      body: 'Send your invite link or code to a colleague who runs screens.',
    },
    {
      icon: Users,
      title: 'They sign up & go live',
      body: 'They create a workspace and get their first screen playing real content.',
    },
    {
      icon: Gift,
      title: 'You both get rewarded',
      body: 'When that screen goes live, you and they each get an extra month (or storage on paid plans).',
    },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>How it works</CardTitle>
        <CardDescription>
          Rewards are earned on real activation — a screen actually going live —
          not just a signup. That keeps the program honest for everyone.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {steps.map((step, i) => {
            const Icon = step.icon;
            return (
              <li key={step.title} className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bg-tertiary text-xs font-semibold text-text-secondary">
                    {i + 1}
                  </span>
                  <Icon
                    className="h-4 w-4 shrink-0 text-[var(--accent)]"
                    aria-hidden
                  />
                </div>
                <p className="text-sm font-medium text-text-primary">
                  {step.title}
                </p>
                <p className="text-xs leading-relaxed text-text-secondary">
                  {step.body}
                </p>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}

function ReferralListCard({
  referrals,
  formatDate,
}: {
  referrals: ReferralSummary[];
  formatDate: (value: Date | string | number) => string;
}): JSX.Element {
  const ordered = useMemo(
    () =>
      [...referrals].sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      ),
    [referrals],
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Your referrals</CardTitle>
        <CardDescription>
          People who signed up with your link, and where each one is in the
          reward flow.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {ordered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-md border border-dashed border-border py-10 text-center">
            <Users className="h-6 w-6 text-text-tertiary" aria-hidden />
            <p className="text-sm font-medium text-text-primary">
              No referrals yet
            </p>
            <p className="max-w-xs text-xs text-text-secondary">
              Share your link above. Each colleague who joins and gets a screen
              live will appear here.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {ordered.map((referral) => {
              const meta = STATUS_META[referral.status];
              return (
                <li
                  key={referral.id}
                  className="flex items-center justify-between gap-4 px-3 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-text-primary">
                      Invited {formatDate(referral.createdAt)}
                    </p>
                    <p className="text-xs text-text-secondary">
                      {referral.rewardedAt
                        ? 'Rewarded ' + formatDate(referral.rewardedAt)
                        : referral.status === ReferralStatus.PENDING
                          ? 'Waiting for their first screen to go live'
                          : referral.status === ReferralStatus.VOID
                            ? 'This referral didn’t qualify for a reward'
                            : 'Activated — reward on the way'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    {referral.reward ? (
                      <span className="hidden text-xs font-medium text-status-success sm:inline">
                        {describeReward(referral.reward)}
                      </span>
                    ) : null}
                    <Badge tone={meta.tone} dot>
                      {meta.label}
                    </Badge>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ReferralsSkeleton(): JSX.Element {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-live="polite">
      {[0, 1].map((i) => (
        <Card key={i}>
          <CardContent className="flex flex-col gap-3 py-6">
            <div className="h-4 w-1/3 animate-pulse rounded bg-bg-tertiary" />
            <div className="h-9 w-full animate-pulse rounded bg-bg-tertiary" />
            <div className="h-4 w-2/3 animate-pulse rounded bg-bg-tertiary" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
