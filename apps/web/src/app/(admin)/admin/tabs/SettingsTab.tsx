'use client';

import { useEffect, useMemo, useState } from 'react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import { Loader2, ShieldCheck } from 'lucide-react';
import { OrgPlan } from '@vewport/shared-types';
import {
  type PlanLimits,
  type PlanLimitsMap,
} from '@/lib/admin-api';
import {
  usePlanLimits,
  useUpdatePlanLimits,
  useRetentionDays,
  useUpdateRetentionDays,
} from '@/hooks/useAdmin';
import { formatErrorMessage } from '@/lib/utils';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { Input } from '@/components/shared/input';
import { Button } from '@/components/shared/button';
import { QueryError } from '@/components/shared/query-error';

const UNLIMITED = Number.MAX_SAFE_INTEGER;

const PLAN_ORDER: OrgPlan[] = [
  OrgPlan.FREE,
  OrgPlan.STARTER,
  OrgPlan.PROFESSIONAL,
  OrgPlan.BUSINESS,
  OrgPlan.ENTERPRISE,
];

/**
 * Field descriptors for the plan-limit grid. `labelKey` resolves under
 * `admin.settings.fields.*`; `hintKey` (when present) resolves under the
 * same namespace and renders as a parenthetical unit after the label.
 */
const FIELDS: ReadonlyArray<{
  key: keyof PlanLimits;
  labelKey: string;
  hintKey?: string;
}> = [
  { key: 'maxScreens', labelKey: 'screens' },
  { key: 'maxStorage', labelKey: 'storage', hintKey: 'storageUnit' },
  { key: 'maxDesigns', labelKey: 'designs' },
  { key: 'maxPreviewRecordings', labelKey: 'recordings' },
];

function toField(v: number): string {
  return v >= UNLIMITED ? '' : String(v);
}
function fromField(s: string): number {
  const t = s.trim();
  if (t === '') return UNLIMITED;
  const n = Math.floor(Number(t));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function draftFromLimits(
  m: PlanLimitsMap,
): Record<string, Record<string, string>> {
  const d: Record<string, Record<string, string>> = {};
  for (const plan of PLAN_ORDER) {
    d[plan] = {};
    for (const f of FIELDS) d[plan][f.key] = toField(m[plan][f.key]);
  }
  return d;
}

/**
 * The existing admin tab — plan-LIMIT editor and retention-window editor.
 * Extracted from /admin/page.tsx during the Phase 5 split so the read-only
 * content tabs sit alongside it without crowding the file. The old
 * tenant-user "grant SUPER_ADMIN" control was removed when the admin console
 * moved to its own identity — staff accounts are managed in the Admins tab.
 *
 * Reads + writes flow through TanStack Query (`@/hooks/useAdmin`). The
 * editable form state (per-plan draft inputs, the retention input value)
 * stays local — it is derived from the cached server data the first time
 * it lands and after each successful save.
 */
export function SettingsTab(): JSX.Element {
  const t = useTranslations('admin.settings');

  const planLimitsQuery = usePlanLimits();
  const retentionQuery = useRetentionDays();

  const updatePlanLimitsMut = useUpdatePlanLimits();
  const updateRetentionMut = useUpdateRetentionDays();

  const limits = planLimitsQuery.data ?? null;

  // Editable per-plan draft. Seeded from the server limits the first time
  // they load and re-seeded after each successful save (server is the
  // source of truth for the canonical value).
  const [draft, setDraft] = useState<Record<string, Record<string, string>>>({});
  const [draftSeeded, setDraftSeeded] = useState<boolean>(false);
  const [savingPlan, setSavingPlan] = useState<OrgPlan | null>(null);

  const [retentionDays, setRetentionDays] = useState<string>('');
  const [retentionSeeded, setRetentionSeeded] = useState<boolean>(false);

  // Seed the editable draft from the cached limits once they arrive.
  useEffect(() => {
    if (limits && !draftSeeded) {
      setDraft(draftFromLimits(limits));
      setDraftSeeded(true);
    }
  }, [limits, draftSeeded]);

  // Seed the retention input from the cached value once it arrives.
  useEffect(() => {
    if (retentionQuery.data && !retentionSeeded) {
      setRetentionDays(String(retentionQuery.data.days));
      setRetentionSeeded(true);
    }
  }, [retentionQuery.data, retentionSeeded]);

  // Surface a retention load failure as a toast (the pre-migration behavior).
  useEffect(() => {
    if (retentionQuery.isError) {
      notify.error(formatErrorMessage(retentionQuery.error));
    }
  }, [retentionQuery.isError, retentionQuery.error]);

  const retentionSaved = retentionQuery.data?.days ?? null;
  const loading = planLimitsQuery.isLoading;
  const savingRetention = updateRetentionMut.isPending;

  async function saveRetention(): Promise<void> {
    const n = Math.floor(Number(retentionDays));
    if (!Number.isFinite(n) || n < 1 || n > 3650) {
      notify.error(t('retention.rangeError'));
      return;
    }
    try {
      const { days } = await updateRetentionMut.mutateAsync(n);
      setRetentionDays(String(days));
      notify.success(t('retention.savedToast', { days }));
    } catch (e) {
      notify.error(formatErrorMessage(e));
    }
  }

  const dirty = useMemo(() => {
    const out: Record<string, boolean> = {};
    if (!limits) return out;
    for (const plan of PLAN_ORDER) {
      out[plan] = FIELDS.some(
        (f) => fromField(draft[plan]?.[f.key] ?? '') !== limits[plan][f.key],
      );
    }
    return out;
  }, [draft, limits]);

  async function save(plan: OrgPlan): Promise<void> {
    setSavingPlan(plan);
    try {
      const patch: Partial<PlanLimits> = {};
      for (const f of FIELDS) patch[f.key] = fromField(draft[plan]?.[f.key] ?? '');
      const next = await updatePlanLimitsMut.mutateAsync({ plan, patch });
      const planDraft: Record<string, string> = {};
      for (const f of FIELDS) planDraft[f.key] = toField(next[plan][f.key]);
      setDraft((prev) => ({ ...prev, [plan]: planDraft }));
      notify.success(t('planLimits.updatedToast', { plan }));
    } catch (e) {
      notify.error(formatErrorMessage(e));
    } finally {
      setSavingPlan(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card data-testid="admin-plan-limits">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-success" aria-hidden />
            {t('planLimits.title')}
          </CardTitle>
          <CardDescription>{t('planLimits.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-text-secondary">
              <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
            </div>
          ) : planLimitsQuery.isError ? (
            <QueryError
              testId="admin-plan-limits-error"
              message="Couldn't load plan limits."
              error={planLimitsQuery.error}
              onRetry={planLimitsQuery.refetch}
            />
          ) : (
            <div className="flex flex-col gap-6">
              {PLAN_ORDER.map((plan) => (
                <div
                  key={plan}
                  className="rounded-lg border border-border p-4"
                  data-testid={`admin-plan-${plan}`}
                >
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-semibold uppercase tracking-wide text-text-primary">
                      {plan}
                    </h3>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => save(plan)}
                      disabled={!dirty[plan] || savingPlan === plan}
                      data-testid={`admin-save-${plan}`}
                    >
                      {savingPlan === plan ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : null}
                      <span>{t('planLimits.save')}</span>
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {FIELDS.map((f) => (
                      <label key={f.key} className="flex flex-col gap-1 text-sm">
                        <span className="text-text-secondary">
                          {t(`fields.${f.labelKey}`)}
                          {f.hintKey ? (
                            <span className="text-text-tertiary">
                              {' '}
                              ({t(`fields.${f.hintKey}`)})
                            </span>
                          ) : null}
                        </span>
                        <Input
                          value={draft[plan]?.[f.key] ?? ''}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              [plan]: {
                                ...prev[plan],
                                [f.key]: e.target.value,
                              },
                            }))
                          }
                          inputMode="numeric"
                          placeholder={t('planLimits.unlimitedPlaceholder')}
                          data-testid={`admin-${plan}-${f.key}`}
                        />
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card data-testid="admin-retention">
        <CardHeader>
          <CardTitle>{t('retention.title')}</CardTitle>
          <CardDescription>{t('retention.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-text-secondary">{t('retention.daysLabel')}</span>
              <Input
                value={retentionDays}
                onChange={(e) => setRetentionDays(e.target.value)}
                inputMode="numeric"
                className="w-32"
                data-testid="admin-retention-days"
              />
            </label>
            <Button
              variant="primary"
              size="md"
              onClick={saveRetention}
              disabled={
                savingRetention ||
                retentionDays.trim() === '' ||
                Number(retentionDays) === retentionSaved
              }
              data-testid="admin-retention-save"
            >
              {savingRetention ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : null}
              <span>{t('retention.save')}</span>
            </Button>
            {retentionSaved !== null ? (
              <span className="pb-2 text-xs text-text-secondary">
                {t('retention.current', { days: retentionSaved })}
              </span>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
