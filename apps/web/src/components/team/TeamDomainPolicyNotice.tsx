'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ShieldCheck } from 'lucide-react';
import type { OrganizationAccessPolicyResponse } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { getOrganizationAccessPolicy } from '@/lib/organization-access-api';
import { Alert } from '@/components/shared/alert';

interface TeamDomainPolicyNoticeProps {
  /** OWNER/ADMIN only — the policy read below is refused for other roles. */
  canManage: boolean;
}

/**
 * Domain-policy awareness strip for the /team page (ADR 176).
 *
 * Two states, both OWNER/ADMIN-only and both deliberately NON-blocking —
 * member management keeps working either way:
 *
 *  1. Policy NOT armed (no VERIFIED domain yet) → an inline explainer that
 *     domain-based access control exists, with a deep-link to Settings →
 *     Security to verify a domain first. (Invites stay enabled; the
 *     server-side policy is inert without a verified domain, so there is
 *     nothing to enforce yet.)
 *  2. Armed AND the mode is not `off` → a compact status line naming the
 *     active mode, so an admin whose invite is about to be refused
 *     403 DOMAIN_POLICY_BLOCKED can see why at a glance.
 *
 * Armed + mode `off` renders nothing — no noise when the feature is simply
 * unused. Query failures also render nothing: this strip is advisory and
 * must never degrade the team page itself. `armed` comes from the policy
 * endpoint — the server's word, never re-derived client-side.
 */
export function TeamDomainPolicyNotice({
  canManage,
}: TeamDomainPolicyNoticeProps): JSX.Element | null {
  const t = useTranslations('team.domainPolicy');
  const activeOrgId = useAuthStore((s) => s.activeOrgId);

  const policyQuery = useQuery<OrganizationAccessPolicyResponse, Error>({
    queryKey: ['organization-access-policy', activeOrgId],
    queryFn: getOrganizationAccessPolicy,
    enabled: canManage,
    staleTime: 60_000,
  });

  if (!canManage) return null;
  // Advisory only: while loading or on any failure, stay silent rather than
  // flashing a wrong claim about the org's security posture.
  if (policyQuery.isLoading || policyQuery.isError || !policyQuery.data) {
    return null;
  }

  const { mode, armed } = policyQuery.data;

  if (!armed) {
    return (
      <div className="mb-4" data-testid="team-domain-policy-notice">
        <Alert variant="info" title={t('verifyPromptTitle')}>
          {/* Mobile density (MOBILE.md §4): this educational notice sits above
              the member roster and cost ~187px there. The title and the CTA
              already carry the whole message; the elaboration is hidden on
              phones and returns at `sm`. */}
          <p className="hidden sm:block">{t('verifyPromptBody')}</p>
          <Link
            href="/settings/security"
            className="mt-2 inline-flex items-center font-medium underline underline-offset-2 max-lg:min-h-11"
            data-testid="team-domain-policy-verify-link"
          >
            {t('verifyCta')}
          </Link>
        </Alert>
      </div>
    );
  }

  if (mode === 'off') return null;

  return (
    <div
      className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] px-4 py-2.5 text-sm text-[color:var(--text-secondary)]"
      data-testid="team-domain-policy-active"
    >
      <ShieldCheck
        className="h-4 w-4 shrink-0 text-[color:var(--text-secondary)]"
        aria-hidden="true"
      />
      <span>
        {mode === 'allowlist' ? t('activeAllowlist') : t('activeBlocklist')}
      </span>
      <Link
        href="/settings/security"
        className="font-medium text-[color:var(--text-primary)] underline underline-offset-2"
        data-testid="team-domain-policy-manage-link"
      >
        {t('manageLink')}
      </Link>
    </div>
  );
}
