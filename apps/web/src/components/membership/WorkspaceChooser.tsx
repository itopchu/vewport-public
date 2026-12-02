'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Building2, Check } from 'lucide-react';
import { OrgPlan } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { useAuthStore } from '@/stores/authStore';
import { setLastActiveOrganization } from '@/lib/membership-api';

const CHOSEN_FLAG = 'vewport.workspace-chosen';

const PLAN_LABEL: Record<OrgPlan, string> = {
  [OrgPlan.FREE]: 'Free',
  [OrgPlan.STARTER]: 'Starter',
  [OrgPlan.PROFESSIONAL]: 'Professional',
  [OrgPlan.CUSTOM]: 'Custom',
  [OrgPlan.BUSINESS]: 'Business',
  [OrgPlan.ENTERPRISE]: 'Enterprise',
};

/**
 * ADR 182 — post-login workspace chooser. Shown once per session ONLY when
 * the user belongs to more than one org AND has no persisted last-active org
 * to default into. Single-org users, and returning multi-org users whose
 * last-active org is known, never see it (zero-friction path preserved).
 *
 * The pick is persisted server-side (`PATCH /organizations/me/active`) so the
 * next login defaults straight in, and mirrored into the auth store so this
 * modal doesn't re-appear.
 */
export function WorkspaceChooser(): JSX.Element | null {
  const t = useTranslations('membership.chooser');
  const user = useAuthStore((s) => s.user);
  const organizations = useAuthStore((s) => s.organizations);
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const setActiveOrg = useAuthStore((s) => s.setActiveOrg);
  const setUser = useAuthStore((s) => s.setUser);

  const alreadyChosen = useMemo<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.sessionStorage.getItem(CHOSEN_FLAG) === '1';
  }, []);

  const [dismissed, setDismissed] = useState(false);
  const [selected, setSelected] = useState<string | null>(activeOrgId);
  const [saving, setSaving] = useState(false);

  const needsChoice =
    !!user &&
    user.lastActiveOrgId == null &&
    organizations.length > 1 &&
    !alreadyChosen &&
    !dismissed;

  if (!needsChoice) return null;

  const confirm = async (): Promise<void> => {
    const orgId = selected ?? organizations[0]?.id ?? null;
    if (!orgId) return;
    setSaving(true);
    try {
      setActiveOrg(orgId);
      if (user) setUser({ ...user, lastActiveOrgId: orgId });
      void setLastActiveOrganization(orgId).catch(() => undefined);
      if (typeof window !== 'undefined') {
        window.sessionStorage.setItem(CHOSEN_FLAG, '1');
      }
      setDismissed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogContent className="max-w-md" data-testid="workspace-chooser">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('subtitle')}</DialogDescription>
        </DialogHeader>

        <ul className="mt-2 space-y-2" role="radiogroup" aria-label={t('title')}>
          {organizations.map((org) => {
            const isSelected = org.id === selected;
            return (
              <li key={org.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => setSelected(org.id)}
                  data-testid={`workspace-chooser-org-${org.id}`}
                  className={
                    'flex w-full items-center gap-3 rounded-md border p-3 text-left transition-colors ' +
                    (isSelected
                      ? 'border-accent-primary bg-accent-primary/5'
                      : 'border-border hover:border-border-focus')
                  }
                >
                  <span
                    aria-hidden
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[color:var(--surface-3)] text-text-secondary"
                  >
                    <Building2 className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-text-primary">
                      {org.name}
                    </span>
                    <span className="block text-xs text-text-tertiary">
                      {PLAN_LABEL[org.plan] ?? org.plan}
                    </span>
                  </span>
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                    {isSelected && (
                      <Check className="h-4 w-4 text-accent-primary" aria-hidden />
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        <DialogFooter>
          <Button
            onClick={() => void confirm()}
            disabled={saving || selected == null}
            data-testid="workspace-chooser-confirm"
          >
            {saving ? t('switching') : t('continue')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
