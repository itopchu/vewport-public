'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import {
  BillingPlan,
  FREE_PERIOD_EXPIRED_CODE,
  type FreePeriodExpiredError,
  type PlanLimitError,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import {
  setFreePeriodExpiredListener,
  setOrgSuspendedListener,
  setPlanLimitListener,
} from '@/lib/api-client';
import {
  OrgSuspendedWall,
  isOrgSuspendedError,
} from '@/components/moderation/OrgSuspendedWall';
import { useBillingStore } from '@/stores/billingStore';
import { useFormatBytes } from '@/components/media/format';
import { planLimitKindKey, planNameKey } from '@/lib/format-billing';
import { useSoftwareRights } from '@/hooks/useBilling';
import { QueryError } from '@/components/shared/query-error';

/**
 * A client-side "error proxy" that surfaces quota-exceeded responses coming
 * back from the API as a modal. Mount once at the dashboard layout root so
 * any page can surface them without prop-drilling. Hosts both the soft
 * PLAN_LIMIT_EXCEEDED quota prompt and the hard FREE_PERIOD_EXPIRED wall.
 */
export function UpgradePromptHost(): JSX.Element | null {
  const rights = useSoftwareRights();
  const tSoftware = useTranslations('billing.software');
  const prompt = useBillingStore((s) => s.upgradePrompt);
  const showUpgradePrompt = useBillingStore((s) => s.showUpgradePrompt);
  const dismissUpgradePrompt = useBillingStore((s) => s.dismissUpgradePrompt);

  const wall = useBillingStore((s) => s.freePeriodWall);
  const showFreePeriodWall = useBillingStore((s) => s.showFreePeriodWall);
  const dismissFreePeriodWall = useBillingStore((s) => s.dismissFreePeriodWall);

  const suspendedWall = useBillingStore((s) => s.orgSuspendedWall);
  const showOrgSuspendedWall = useBillingStore((s) => s.showOrgSuspendedWall);
  const dismissOrgSuspendedWall = useBillingStore((s) => s.dismissOrgSuspendedWall);

  useEffect(() => {
    setPlanLimitListener((payload: unknown) => {
      if (isPlanLimitError(payload)) {
        showUpgradePrompt(payload);
      }
    });
    setFreePeriodExpiredListener((payload: unknown) => {
      if (isFreePeriodExpiredError(payload)) {
        showFreePeriodWall(payload);
      }
    });
    setOrgSuspendedListener((payload: unknown) => {
      if (isOrgSuspendedError(payload)) {
        showOrgSuspendedWall(payload);
      }
    });
    return () => {
      setPlanLimitListener(null);
      setFreePeriodExpiredListener(null);
      setOrgSuspendedListener(null);
    };
  }, [showUpgradePrompt, showFreePeriodWall, showOrgSuspendedWall]);

  // Moderation suspension outranks every billing surface — it blocks
  // reads as well as writes, so it wins when multiple walls queue up.
  if (suspendedWall) {
    return <OrgSuspendedWall onDismiss={dismissOrgSuspendedWall} />;
  }

  if ((wall || prompt) && (!rights.data || rights.isError)) {
    return <Dialog open onOpenChange={next => { if (!next) { dismissFreePeriodWall(); dismissUpgradePrompt(); } }}><DialogContent data-testid="software-limit-status"><DialogHeader><DialogTitle>{tSoftware('title')}</DialogTitle><DialogDescription>{rights.isError ? tSoftware('loadError') : tSoftware('loading')}</DialogDescription></DialogHeader>{rights.isError ? <QueryError message={tSoftware('loadError')} onRetry={() => void rights.refetch()} /> : null}<DialogFooter><Button variant="secondary" onClick={() => { dismissFreePeriodWall(); dismissUpgradePrompt(); }}>{tSoftware('dismiss')}</Button></DialogFooter></DialogContent></Dialog>;
  }
  if ((wall || prompt) && rights.data?.profile === 'self-deployed') {
    return <LocalLimitPrompt storage={prompt?.kind === 'storageBytes'} onDismiss={() => { dismissFreePeriodWall(); dismissUpgradePrompt(); }} />;
  }

  if (wall) {
    return <FreePeriodWall error={wall} onDismiss={dismissFreePeriodWall} />;
  }

  if (!prompt) return null;

  return (
    <UpgradePrompt
      error={prompt}
      onDismiss={dismissUpgradePrompt}
    />
  );
}

function LocalLimitPrompt({ storage, onDismiss }: { storage: boolean; onDismiss: () => void }): JSX.Element {
  const t = useTranslations('billing.software');
  return <Dialog open onOpenChange={next => { if (!next) onDismiss(); }}><DialogContent data-testid="software-local-limit-dialog"><DialogHeader><DialogTitle>{t('localLimitTitle')}</DialogTitle><DialogDescription>{storage ? t('storageGuidance') : t('localAccessBody')}</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" onClick={onDismiss}>{t('dismiss')}</Button><Link href={storage ? '/media' : '/billing'} onClick={onDismiss} className="inline-flex min-h-11 items-center justify-center rounded-md bg-accent-primary px-4 text-sm font-medium text-[color:var(--accent-on)] hover:bg-accent-primary-hover" data-testid="software-local-limit-cta">{storage ? t('manageStorage') : t('configurationHelp')}</Link></DialogFooter></DialogContent></Dialog>;
}

interface FreePeriodWallProps {
  error: FreePeriodExpiredError;
  onDismiss: () => void;
}

/**
 * The hard upgrade WALL for a FREE org whose 3-month period has lapsed.
 * Unlike the soft quota prompt, this signals a block: content is preserved
 * but playback / mutations are locked until the org upgrades. The CTA points
 * at the server-supplied `upgradePath` (defaults to /billing).
 */
export function FreePeriodWall({ error, onDismiss }: FreePeriodWallProps): JSX.Element {
  const t = useTranslations('billing.freePeriodWall');

  return (
    <Dialog open onOpenChange={(next: boolean) => { if (!next) onDismiss(); }}>
      <DialogContent data-testid="free-period-wall">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('body')}</DialogDescription>
        </DialogHeader>

        <p className="text-sm text-text-secondary">{t('reassurance')}</p>

        <DialogFooter>
          <Button variant="secondary" onClick={onDismiss}>
            {t('dismiss')}
          </Button>
          <Link
            href={error.upgradePath || '/billing'}
            onClick={onDismiss}
            className="inline-flex h-10 items-center justify-center rounded-md bg-accent-primary px-4 text-sm font-medium text-[color:var(--accent-on)] transition-colors hover:bg-accent-primary-hover"
            data-testid="free-period-wall-cta"
          >
            {t('cta')}
          </Link>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function isFreePeriodExpiredError(payload: unknown): payload is FreePeriodExpiredError {
  if (typeof payload !== 'object' || payload === null) return false;
  const p = payload as Record<string, unknown>;
  return (
    p.code === FREE_PERIOD_EXPIRED_CODE &&
    typeof p.upgradePath === 'string'
  );
}

interface UpgradePromptProps {
  error: PlanLimitError;
  onDismiss: () => void;
}

type BodyKey = `body${ReturnType<typeof planLimitKindKey>}`;
type DescriptionKey = `description${ReturnType<typeof planLimitKindKey>}`;

export function UpgradePrompt({ error, onDismiss }: UpgradePromptProps): JSX.Element {
  const t = useTranslations('billing.upgradePrompt');
  const tPlanName = useTranslations('billing.plans');
  const formatBytes = useFormatBytes();

  const kindSuffix = planLimitKindKey(error.kind);
  const descriptionKey: DescriptionKey = `description${kindSuffix}`;
  const bodyKey: BodyKey = `body${kindSuffix}`;

  const planName = tPlanName(`${planNameKey(error.plan)}.name`);

  const currentLabel = error.kind === 'storageBytes'
    ? formatBytes(error.current)
    : String(error.current);
  const limitLabel = error.kind === 'storageBytes'
    ? formatBytes(error.limit)
    : String(error.limit);

  return (
    <Dialog open onOpenChange={(next: boolean) => { if (!next) onDismiss(); }}>
      <DialogContent data-testid="upgrade-prompt">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>
            {t.rich(descriptionKey, {
              planName,
              current: currentLabel,
              limit: limitLabel,
              b: (chunks) => <strong>{chunks}</strong>,
            })}
          </DialogDescription>
        </DialogHeader>

        <p className="text-sm text-text-secondary">{t(bodyKey)}</p>

        <DialogFooter>
          <Button variant="secondary" onClick={onDismiss}>
            {t('dismiss')}
          </Button>
          <Link
            href={error.upgradePath}
            onClick={onDismiss}
            className="inline-flex h-10 items-center justify-center rounded-md bg-accent-primary px-4 text-sm font-medium text-[color:var(--accent-on)] transition-colors hover:bg-accent-primary-hover"
            data-testid="upgrade-prompt-cta"
          >
            {t('cta')}
          </Link>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function isPlanLimitError(payload: unknown): payload is PlanLimitError {
  if (typeof payload !== 'object' || payload === null) return false;
  const p = payload as Record<string, unknown>;
  return (
    p.code === 'PLAN_LIMIT_EXCEEDED' &&
    typeof p.limit === 'number' &&
    typeof p.current === 'number' &&
    typeof p.plan === 'string' &&
    typeof p.kind === 'string' &&
    typeof p.upgradePath === 'string'
  );
}

// Re-export `BillingPlan` for tests/consumers that previously imported it
// transitively via this module. (No runtime effect.)
export type { BillingPlan };
