'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Mail } from 'lucide-react';
import { useMyInvitations } from '@/hooks/useMembership';

/**
 * ADR 182 — topbar entry point to the cross-org invitation inbox. Shows a
 * count badge when the logged-in user has pending invites and links to the
 * /invitations surface. Renders nothing (not even the icon) when there are
 * no invitations, so the chrome stays quiet for the common single-org case.
 */
export function InvitationsBell(): JSX.Element | null {
  const t = useTranslations('membership.inbox');
  const query = useMyInvitations();
  const count = query.data?.length ?? 0;

  // Only surface the entry point when there is something to act on — no
  // permanent empty bell competing with the other topbar controls.
  if (count === 0) return null;

  return (
    <Link
      href="/invitations"
      aria-label={t('bellAria', { count })}
      title={t('bellAria', { count })}
      data-testid="topbar-invitations-bell"
      className="relative inline-flex h-8 w-8 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
    >
      <Mail className="h-[1.125rem] w-[1.125rem]" aria-hidden />
      <span
        data-testid="topbar-invitations-count"
        className="absolute -right-1 -top-1 inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-[color:var(--accent)] px-1 text-2xs font-semibold text-[color:var(--accent-text)]"
      >
        {count > 9 ? '9+' : count}
      </span>
    </Link>
  );
}
