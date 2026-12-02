'use client';

/**
 * SampleContentBanner — a dismissible info strip shown on the dashboard
 * while the org still holds first-run sample content.
 *
 * Visible only when `useOnboardingState().sampleContentCount > 0` AND the
 * current user OWNS the active org — clear-samples is an OWNER-only endpoint,
 * so showing the action to a non-owner would only earn a 403. It tells the
 * owner they're exploring seeded "[Sample]" content and offers a one-click
 * "Clear samples" (via useClearSamples). Dismissal is PER SESSION — a
 * module-scoped flag, not persisted — so it stays hidden for the rest of the
 * tab's life but reappears on the next visit until the samples are cleared.
 *
 * Clearing surfaces a toast (success or error — never swallowed) and, on
 * success, the count drops to 0 so the banner self-hides on the next paint.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Loader2, Sparkles, X } from 'lucide-react';
import { OrgRole } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { useOnboardingState, useClearSamples } from '@/hooks/useOnboarding';
import { Button } from '@/components/shared/button';

/**
 * Per-session dismissal. Module-scoped (not persisted) so a dismiss sticks
 * across remounts within the tab but resets on reload — the banner returns
 * until the samples are genuinely cleared.
 */
let dismissedThisSession = false;

export function SampleContentBanner(): JSX.Element | null {
  const t = useTranslations('onboarding.banner');
  const { data: state } = useOnboardingState();
  const clearMutation = useClearSamples();
  const [dismissed, setDismissed] = useState(dismissedThisSession);

  // Clear-samples is OWNER-only; only owners see the banner (matches the
  // role check in WelcomeLauncher / OnboardingTourLauncher).
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const organizations = useAuthStore((s) => s.organizations);
  const isOwner =
    organizations.find((o) => o.id === activeOrgId)?.role === OrgRole.OWNER;

  const count = state?.sampleContentCount ?? 0;
  if (!isOwner || count <= 0 || dismissed) return null;

  const handleDismiss = (): void => {
    dismissedThisSession = true;
    setDismissed(true);
  };

  const handleClear = (): void => {
    clearMutation.mutate(undefined, {
      onSuccess: (result) => {
        const removed =
          result.removed.designs +
          result.removed.compositions +
          result.removed.playlists +
          result.removed.screens;
        notify.success(t('cleared', { count: removed }));
      },
      onError: () => {
        notify.error(t('clearFailed'));
      },
    });
  };

  return (
    <div
      data-testid="sample-content-banner"
      role="status"
      className="mb-4 flex flex-col gap-3 rounded-lg border border-status-warning/30 bg-[color:var(--tone-warning-bg)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-2.5 sm:items-center">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[color:var(--surface-1)] text-[color:var(--tone-warning-fg)]">
          <Sparkles className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium text-[color:var(--text-1)]">
            {t('title')}
          </p>
          <p className="mt-0.5 text-xs text-[color:var(--text-2)]">
            {t('body', { count })}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-auto">
        <Button
          variant="secondary"
          size="sm"
          onClick={handleClear}
          disabled={clearMutation.isPending}
          data-testid="sample-banner-clear"
        >
          {clearMutation.isPending && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          )}
          {clearMutation.isPending ? t('clearing') : t('clear')}
        </Button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={t('dismissAria')}
          data-testid="sample-banner-dismiss"
          className="rounded p-1.5 text-[color:var(--text-3)] transition-colors hover:bg-[color:var(--surface-2)] hover:text-[color:var(--text-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
