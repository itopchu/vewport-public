'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { SoftwareRightsSnapshot } from '@vewport/shared-types';
import { OrgRole } from '@vewport/shared-types';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/shared/card';
import { Button } from '@/components/shared/button';
import { PageHeader } from '@/components/shared/PageHeader';
import { QueryError } from '@/components/shared/query-error';
import { useSoftwareHostingStatus } from '@/hooks/useBilling';
import { useAuthStore } from '@/stores/authStore';
import { cn } from '@/lib/utils';

interface SelfDeployedBillingProps {
  rights: SoftwareRightsSnapshot;
  onRefresh: () => void;
  refreshing?: boolean;
}

export function SelfDeployedBilling({ rights, onRefresh, refreshing = false }: SelfDeployedBillingProps): JSX.Element {
  const t = useTranslations('billing.software');
  const hosting = useSoftwareHostingStatus();
  const role = useAuthStore(s => s.organizations.find(org => org.id === s.activeOrgId)?.role);
  const billingRole = role === OrgRole.OWNER || role === OrgRole.ADMIN;
  const active = rights.status === 'active';
  return <div className="mx-auto max-w-[80rem] space-y-6" data-testid="self-deployed-billing">
    <PageHeader title={t('title')} description={t('description')} primaryAction={<Button variant="secondary" onClick={onRefresh} disabled={refreshing} data-testid="software-rights-refresh">{t('refresh')}</Button>} />
    <Card data-testid="software-rights-card" data-rights-state={rights.status}>
      <CardHeader><CardTitle>{t('selfDeployed')}</CardTitle><CardDescription>{t(`status.${rights.status}`)}</CardDescription></CardHeader>
      <CardContent>
        <p data-testid="software-rights-guidance" className={cn('rounded-md p-4 text-sm leading-relaxed', active ? 'bg-[color:var(--tone-success-bg)] text-[color:var(--tone-success-fg)]' : 'bg-[color:var(--tone-warning-bg)] text-[color:var(--tone-warning-fg)]')}>{t(`guidance.${rights.status}`)}</p>
        <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
          <div><dt className="text-text-tertiary">{t('coreVersion')}</dt><dd className="mt-1 break-words font-medium text-text-primary" data-testid="software-core-version">{rights.coreVersion}</dd></div>
          <div><dt className="text-text-tertiary">{t('purchasedVersion')}</dt><dd className="mt-1 break-words font-medium text-text-primary" data-testid="software-purchased-version">{rights.purchasedVersion ?? t('unavailable')}</dd></div>
          <div><dt className="text-text-tertiary">{t('screens')}</dt><dd className="mt-1 font-medium text-text-primary" data-testid="software-screen-entitlement">{active && rights.commercialScreens === 'unlimited' ? t('unlimited') : t('notActive')}</dd></div>
          <div><dt className="text-text-tertiary">{t('storage')}</dt><dd className="mt-1 font-medium text-text-primary" data-testid="software-storage-budget">{active && rights.operationalStorageMb !== null ? t('storageValue', { amount: rights.operationalStorageMb }) : t('notActive')}</dd></div>
        </dl>
        <p className="text-sm leading-relaxed text-text-secondary">{t('storageGuidance')}</p>
        <div className="flex flex-wrap gap-3"><Link href="/media" className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-medium text-text-primary hover:bg-bg-tertiary">{t('manageStorage')}</Link><Link href="/help/admin-guide#billing-and-plans" className="inline-flex min-h-11 items-center rounded-md px-4 text-sm font-medium text-accent-text hover:underline">{t('configurationHelp')}</Link></div>
      </CardContent>
    </Card>
    {billingRole && hosting.isPending ? <Card role="status" data-testid="software-hosting-loading"><p className="text-sm text-text-secondary">{t('hostingLoading')}</p></Card> : null}
    {billingRole && hosting.isError ? <QueryError testId="software-hosting-error" message={t('hostingError')} onRetry={() => void hosting.refetch()} /> : null}
    {billingRole && hosting.data?.hosting.subscriptionPresent ? <Card data-testid="software-hosting-metadata"><CardHeader><CardTitle>{t('hostingTitle')}</CardTitle><CardDescription>{t('hostingDescription')}</CardDescription></CardHeader><p className="text-sm leading-relaxed text-text-secondary">{t('hostingRecorded')}</p></Card> : null}
  </div>;
}
