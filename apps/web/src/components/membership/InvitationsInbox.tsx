'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Building2, Mail, ShieldCheck } from 'lucide-react';
import {
  type DiscoverableOrganization,
  type MyInvitationListItem,
} from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { EmptyState } from '@/components/shared/empty-state';
import { EmptyStateHelp } from '@/components/shared/EmptyStateHelp';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { setLastActiveOrganization } from '@/lib/membership-api';
import { resendVerificationEmail } from '@/lib/users-api';
import {
  useAcceptInvitation,
  useDeclineInvitation,
  useDiscoverableOrganizations,
  useMyInvitations,
  useRequestToJoin,
} from '@/hooks/useMembership';

const EMAIL_UNVERIFIED_CODE = 'EMAIL_UNVERIFIED';

/**
 * ADR 182 — the cross-org membership surface. Two sections:
 *   1. Invitations you've received (accept → join + switch; decline → drop).
 *   2. "Find your team": orgs at your verified email domain you can ask to
 *      join.
 */
export function InvitationsInbox(): JSX.Element {
  const t = useTranslations('membership.inbox');
  const router = useRouter();

  const invitationsQuery = useMyInvitations();
  const acceptMut = useAcceptInvitation();
  const declineMut = useDeclineInvitation();

  const setOrganizations = useAuthStore((s) => s.setOrganizations);
  const setActiveOrg = useAuthStore((s) => s.setActiveOrg);

  const invitations = useMemo<MyInvitationListItem[]>(
    () => invitationsQuery.data ?? [],
    [invitationsQuery.data],
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string): void => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 5000);
  };

  const handleAccept = async (inv: MyInvitationListItem): Promise<void> => {
    setBusyId(inv.id);
    try {
      const result = await acceptMut.mutateAsync(inv.id);
      // Merge the refreshed org list, then switch INTO the joined org so
      // the dashboard remounts against the new tenant.
      setOrganizations(result.organizations);
      setActiveOrg(result.joinedOrganizationId);
      // Persist the choice as last-active (best-effort; a UI hint only).
      void setLastActiveOrganization(result.joinedOrganizationId).catch(
        () => undefined,
      );
      showToast(t('accepted', { org: inv.organizationName }));
      router.push('/dashboard');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(t('acceptFailed', { message: msg }));
      setBusyId(null);
    }
  };

  const handleDecline = async (inv: MyInvitationListItem): Promise<void> => {
    setBusyId(inv.id);
    try {
      await declineMut.mutateAsync(inv.id);
      showToast(t('declined', { org: inv.organizationName }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(t('declineFailed', { message: msg }));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <PageHeader title={t('title')} description={t('subtitle')} />

      {toast && (
        <div
          className="mb-4 rounded-md border border-[color:var(--tone-success-fg)]/30 bg-[color:var(--tone-success-bg)] p-3 text-sm text-[color:var(--tone-success-fg)]"
          data-testid="invitations-toast"
          role="status"
        >
          {toast}
        </div>
      )}

      {invitationsQuery.isPending ? (
        <p className="text-sm text-text-tertiary" data-testid="invitations-loading">
          {t('loading')}
        </p>
      ) : invitations.length === 0 ? (
        <EmptyState
          testId="invitations-empty"
          icon={Mail}
          title={t('empty.title')}
          description={t('empty.description')}
          footer={
            <EmptyStateHelp
              prompt={t('help.prompt')}
              learnMoreLabel={t('help.learnMore')}
              learnMoreHref="/help#team"
              testId="invitations-empty-help"
            />
          }
        />
      ) : (
        <ul className="space-y-3" data-testid="invitations-list">
          {invitations.map((inv) => (
            <InvitationRow
              key={inv.id}
              invitation={inv}
              busy={busyId === inv.id}
              onAccept={() => void handleAccept(inv)}
              onDecline={() => void handleDecline(inv)}
            />
          ))}
        </ul>
      )}

      <DiscoverSection onToast={showToast} />
    </div>
  );
}

interface InvitationRowProps {
  invitation: MyInvitationListItem;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
}

function InvitationRow({
  invitation,
  busy,
  onAccept,
  onDecline,
}: InvitationRowProps): JSX.Element {
  const t = useTranslations('membership.inbox');
  const tRoles = useTranslations('team.roles');
  const locale = useLocale();
  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }),
    [locale],
  );
  return (
    <li
      data-testid={`invitation-row-${invitation.id}`}
      className="flex flex-col gap-3 rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden
          className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--surface-3)] text-text-secondary"
        >
          <Building2 className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="truncate font-medium text-text-primary">
            {invitation.organizationName}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-text-tertiary">
            <Badge tone="info">{tRoles(invitation.role)}</Badge>
            <span>
              {t('invitedBy', { name: invitation.invitedByName })}
            </span>
            <span aria-hidden>·</span>
            <span>
              {t('expires', {
                date: dateFmt.format(new Date(invitation.expiresAt)),
              })}
            </span>
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          variant="secondary"
          onClick={onDecline}
          disabled={busy}
          data-testid={`invitation-decline-${invitation.id}`}
        >
          {t('decline')}
        </Button>
        <Button
          onClick={onAccept}
          disabled={busy}
          data-testid={`invitation-accept-${invitation.id}`}
        >
          {busy ? t('accepting') : t('accept')}
        </Button>
      </div>
    </li>
  );
}

interface DiscoverSectionProps {
  onToast: (msg: string) => void;
}

function DiscoverSection({ onToast }: DiscoverSectionProps): JSX.Element | null {
  const t = useTranslations('membership.discover');
  const query = useDiscoverableOrganizations();
  const requestMut = useRequestToJoin();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [emailUnverified, setEmailUnverified] = useState(false);
  const [resent, setResent] = useState(false);

  const orgs = useMemo<DiscoverableOrganization[]>(
    () => query.data ?? [],
    [query.data],
  );

  const handleRequest = async (org: DiscoverableOrganization): Promise<void> => {
    setBusyId(org.id);
    try {
      await requestMut.mutateAsync(org.id);
      onToast(t('requested', { org: org.name }));
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === EMAIL_UNVERIFIED_CODE) {
        setEmailUnverified(true);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        onToast(t('requestFailed', { message: msg }));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleResendVerification = async (): Promise<void> => {
    try {
      await resendVerificationEmail();
      setResent(true);
    } catch {
      // Best-effort; the message stays and the user can retry.
    }
  };

  // Nothing to discover and the caller's email is verified: hide entirely
  // rather than showing an empty section.
  if (!query.isPending && orgs.length === 0 && !emailUnverified) {
    return null;
  }

  return (
    <section className="mt-10" data-testid="discover-section">
      <h2 className="font-display text-lg font-semibold text-text-primary">
        {t('title')}
      </h2>
      <p className="mt-1 text-sm text-text-secondary">{t('subtitle')}</p>

      {emailUnverified && (
        <div
          className="mt-3 flex flex-col gap-2 rounded-md border border-[color:var(--tone-warning-fg)]/30 bg-[color:var(--tone-warning-bg)] p-3 text-sm text-[color:var(--tone-warning-fg)] sm:flex-row sm:items-center sm:justify-between"
          data-testid="discover-email-unverified"
          role="alert"
        >
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />
            {t('emailUnverified')}
          </span>
          <Button
            variant="secondary"
            onClick={() => void handleResendVerification()}
            disabled={resent}
            data-testid="discover-resend-verification"
          >
            {resent ? t('verificationSent') : t('resendVerification')}
          </Button>
        </div>
      )}

      {query.isPending ? (
        <p className="mt-3 text-sm text-text-tertiary">{t('loading')}</p>
      ) : orgs.length > 0 ? (
        <ul className="mt-3 space-y-2" data-testid="discover-list">
          {orgs.map((org) => (
            <li
              key={org.id}
              data-testid={`discover-row-${org.id}`}
              className="flex items-center justify-between gap-3 rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-4"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  aria-hidden
                  className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[color:var(--surface-3)] text-text-secondary"
                >
                  {org.logoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={org.logoUrl}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <Building2 className="h-4 w-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="truncate font-medium text-text-primary">
                    {org.name}
                  </p>
                  <p className="text-xs text-text-tertiary">
                    {t('members', { count: org.memberCount })}
                  </p>
                </div>
              </div>
              <Button
                variant="secondary"
                onClick={() => void handleRequest(org)}
                disabled={busyId === org.id}
                data-testid={`discover-request-${org.id}`}
              >
                {busyId === org.id ? t('requesting') : t('request')}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
