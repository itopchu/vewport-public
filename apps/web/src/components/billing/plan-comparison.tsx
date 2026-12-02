'use client';

import { Check, Minus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { BillingPlan } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/uiStore';
import { planNameKey, type PlanNameKey } from '@/lib/format-billing';

/**
 * Months of an annual plan that are actually billed (annual = 10× monthly →
 * 2 months free). Both the displayed savings percentage AND any annual price
 * math derive from this ONE number, so the "save ~17%" badge is data-derived,
 * never a hardcoded string. Mirrors the marketing pricing model
 * (`apps/marketing/src/lib/pricing.ts`: annual = monthly × 10).
 */
export const ANNUAL_MONTHS_BILLED = 10;

/** Whole-percent annual discount, derived (1 − 10/12 = 16.6% → 17%). */
export const ANNUAL_SAVINGS_PERCENT = Math.round(
  (1 - ANNUAL_MONTHS_BILLED / 12) * 100,
);

/**
 * Numeric €/month for the FIXED named self-serve tiers, used only to
 * compute the annual per-month-equivalent + total shown on `PlanCard` when
 * annual billing is selected — the same numbers already baked into
 * `billing.plans.<id>.priceLabel` (i18n), made computable. Custom has no
 * single fixed price (it's screens × `CUSTOM_PRICING.screenUnitEur` from
 * `@vewport/shared-types`) and stays out of this map. Mirrors the marketing
 * pricing model (`apps/marketing/src/lib/pricing.ts` `TIERS[].monthlyEur`).
 */
export const NAMED_TIER_MONTHLY_EUR: Partial<Record<BillingPlan, number>> = {
  [BillingPlan.STARTER]: 15,
  [BillingPlan.PROFESSIONAL]: 50,
};

/** Annual per-month equivalent for a fixed monthly price (annual = 10× monthly). */
export function annualMonthlyEquivalentEur(monthlyEur: number): number {
  return Math.round(((monthlyEur * ANNUAL_MONTHS_BILLED) / 12) * 100) / 100;
}

/** Annual total for a fixed monthly price (10 months billed, 2 free). */
export function annualTotalEur(monthlyEur: number): number {
  return monthlyEur * ANNUAL_MONTHS_BILLED;
}

interface BillingCycleToggleProps {
  value: 'monthly' | 'annual';
  onChange: (cycle: 'monthly' | 'annual') => void;
}

/**
 * Segmented monthly/annual control for the billing pricing UI. Shared by the
 * comparison matrix (which renders it) and read by every plan card via the
 * `uiStore.billingCycle` source of truth. The annual option carries a
 * data-derived "save ~{percent}%" badge. Display-only — choosing annual never
 * starts a charge; the plan card gates annual checkout on a configured annual
 * price and otherwise shows "coming soon".
 */
export function BillingCycleToggle({
  value,
  onChange,
}: BillingCycleToggleProps): JSX.Element {
  const t = useTranslations('billing.cycle');
  return (
    <div
      role="radiogroup"
      aria-label={t('ariaLabel')}
      data-testid="billing-cycle-toggle"
      className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-secondary p-1"
    >
      <button
        type="button"
        role="radio"
        aria-checked={value === 'monthly'}
        onClick={() => onChange('monthly')}
        data-testid="billing-cycle-monthly"
        className={cn(
          'rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
          value === 'monthly'
            ? 'bg-[var(--accent)] text-white'
            : 'text-text-secondary hover:text-text-primary',
        )}
      >
        {t('monthly')}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value === 'annual'}
        onClick={() => onChange('annual')}
        data-testid="billing-cycle-annual"
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
          value === 'annual'
            ? 'bg-[var(--accent)] text-white'
            : 'text-text-secondary hover:text-text-primary',
        )}
      >
        {t('annual')}
        <span
          className={cn(
            'rounded-full px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wide',
            value === 'annual'
              ? 'bg-white/20 text-white'
              : 'bg-[var(--tone-brand-bg)] text-[var(--tone-brand-fg)]',
          )}
        >
          {t('saveBadge', { percent: ANNUAL_SAVINGS_PERCENT })}
        </span>
      </button>
    </div>
  );
}

/**
 * Honest feature-comparison matrix shown beneath the plan cards.
 *
 * The top block lists the ONLY things that differ between plans —
 * screens, storage, the Free-only watermark, and the Free-only
 * 3-month limit. The bottom block ("Included on every plan") makes the
 * cross-cutting promise explicit: every plan ships unlimited everything
 * and every tool, so each of those rows is a ✓ across all four columns.
 *
 * Plan names are pulled from the single source of truth
 * (`billing.plans.<id>.name`). Row labels + cell-value words come from
 * `billing.comparison.*`. Numeric cell values are static and mirror what
 * the API enforces; nothing is fabricated.
 */

const COLUMNS: ReadonlyArray<{ plan: BillingPlan; planNameKey: PlanNameKey }> = [
  { plan: BillingPlan.FREE, planNameKey: planNameKey(BillingPlan.FREE) },
  { plan: BillingPlan.STARTER, planNameKey: planNameKey(BillingPlan.STARTER) },
  {
    plan: BillingPlan.PROFESSIONAL,
    planNameKey: planNameKey(BillingPlan.PROFESSIONAL),
  },
  { plan: BillingPlan.CUSTOM, planNameKey: planNameKey(BillingPlan.CUSTOM) },
];

/**
 * One cell value: a boolean (✓ / —), the literal `'included'` /
 * `'unlimited'` keywords (mapped to localized words), or a literal
 * string rendered as-is (numbers, units, "your choice").
 */
type Cell = string | boolean;

type DiffRowKey =
  | 'rowScreens'
  | 'rowStorage'
  | 'rowWatermark'
  | 'rowFreePeriod';

type IncludedRowKey =
  | 'rowUnlimitedDesigns'
  | 'rowUnlimitedCompositions'
  | 'rowUnlimitedVideoWalls'
  | 'rowUnlimitedRecordings'
  | 'rowAllTools'
  | 'rowLivestream'
  | 'rowAnalytics'
  | 'rowScheduling'
  | 'rowSso'
  | 'rowApi';

/** The quotas that genuinely differ between plans. */
const DIFF_ROWS: ReadonlyArray<{ labelKey: DiffRowKey; values: [Cell, Cell, Cell, Cell] }> = [
  { labelKey: 'rowScreens', values: ['1', '3', '10', 'yourChoice'] },
  { labelKey: 'rowStorage', values: ['100 MB', '5 GB', '50 GB', 'storagePerScreen'] },
  { labelKey: 'rowWatermark', values: [true, false, false, false] },
  { labelKey: 'rowFreePeriod', values: [true, false, false, false] },
];

/** Everything else is included on EVERY plan — a ✓ in all four columns. */
const INCLUDED_ROWS: ReadonlyArray<IncludedRowKey> = [
  'rowUnlimitedDesigns',
  'rowUnlimitedCompositions',
  'rowUnlimitedVideoWalls',
  'rowUnlimitedRecordings',
  'rowAllTools',
  'rowLivestream',
  'rowAnalytics',
  'rowScheduling',
  'rowSso',
  'rowApi',
];

interface CellValueProps {
  value: Cell;
  literals: Record<string, string>;
  includedAria: string;
  notIncludedAria: string;
}

function CellValue({
  value,
  literals,
  includedAria,
  notIncludedAria,
}: CellValueProps): JSX.Element {
  if (value === true) {
    return (
      <Check
        className="mx-auto h-4 w-4 text-[var(--success-500)]"
        aria-label={includedAria}
      />
    );
  }
  if (value === false) {
    return (
      <Minus
        className="mx-auto h-4 w-4 text-text-tertiary"
        aria-label={notIncludedAria}
      />
    );
  }
  return <span className="text-text-primary">{literals[value] ?? value}</span>;
}

interface PlanComparisonProps {
  currentPlan: BillingPlan | null;
}

export function PlanComparison({
  currentPlan,
}: PlanComparisonProps): JSX.Element {
  const t = useTranslations('billing.comparison');
  const tCycle = useTranslations('billing.cycle');
  const tPlanName = useTranslations('billing.plans');

  const billingCycle = useUIStore((s) => s.billingCycle);
  const setBillingCycle = useUIStore((s) => s.setBillingCycle);

  const includedAria = t('includedAria');
  const notIncludedAria = t('notIncludedAria');

  // Literal cell-value words that need localizing (the rest of the cell
  // values are pure numbers/units and render as-is).
  const literals: Record<string, string> = {
    yourChoice: t('yourChoice'),
    storagePerScreen: t('storagePerScreen'),
  };

  // The deprecated ENTERPRISE tier highlights the Custom column.
  const highlightPlan =
    currentPlan === BillingPlan.ENTERPRISE ? BillingPlan.CUSTOM : currentPlan;

  return (
    <div className="space-y-4">
      <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
        <BillingCycleToggle value={billingCycle} onChange={setBillingCycle} />
        <p
          className="text-xs text-text-secondary"
          data-testid="billing-cycle-note"
        >
          {billingCycle === 'annual'
            ? tCycle('annualNote', { percent: ANNUAL_SAVINGS_PERCENT })
            : tCycle('monthlyNote', { percent: ANNUAL_SAVINGS_PERCENT })}
        </p>
      </div>
      {/* At `min-w-[34rem]` this matrix is 544px inside a 356px viewport, so the
          rightmost plans were off-screen on a phone (MOBILE.md §4).
          It is NOT cardified, deliberately: `billing/page.tsx` already renders a
          `PlanCard` per plan directly above, and DIFF_ROWS (screens · storage ·
          watermark · free period) are the exact four facts each of those cards
          already lists. A per-plan card stack here would be a verbatim
          duplicate — redundant content is not a mobile improvement. The matrix
          is a pointer-only comparison affordance; on touch the plan cards ARE
          the comparison. */}
      <div
        className="hidden overflow-x-auto rounded-lg border border-border lg:block"
        data-testid="plan-comparison"
      >
        <table className="w-full min-w-[34rem] border-collapse text-sm">
        <caption className="sr-only">{t('caption')}</caption>
        <thead>
          <tr className="border-b border-border bg-bg-secondary">
            <th
              scope="col"
              className="px-4 py-2.5 text-left font-medium text-text-secondary"
            >
              {t('headerLabel')}
            </th>
            {COLUMNS.map((col) => {
              const isCurrent = highlightPlan === col.plan;
              return (
                <th
                  key={col.plan}
                  scope="col"
                  data-testid={'plan-comparison-col-' + col.plan}
                  aria-current={isCurrent ? 'true' : undefined}
                  className={cn(
                    'px-4 py-2.5 text-center font-semibold',
                    isCurrent
                      ? 'bg-[var(--tone-brand-bg)] text-[var(--tone-brand-fg)]'
                      : 'text-text-primary',
                  )}
                >
                  {tPlanName(`${col.planNameKey}.name`)}
                  {isCurrent && (
                    <span className="ml-1 text-3xs font-medium uppercase tracking-wide text-[var(--tone-brand-fg)]">
                      {t('currentTag')}
                    </span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {DIFF_ROWS.map((row) => (
            <tr
              key={row.labelKey}
              className="border-b border-border"
            >
              <th
                scope="row"
                className="px-4 py-2 text-left font-normal text-text-secondary"
              >
                {t(row.labelKey)}
              </th>
              {row.values.map((value, i) => {
                const col = COLUMNS[i]!;
                const isCurrent = highlightPlan === col.plan;
                return (
                  <td
                    key={col.plan}
                    className={cn(
                      'px-4 py-2 text-center tabular-nums',
                      isCurrent && 'bg-[var(--tone-brand-bg)]',
                    )}
                  >
                    <CellValue
                      value={value}
                      literals={literals}
                      includedAria={includedAria}
                      notIncludedAria={notIncludedAria}
                    />
                  </td>
                );
              })}
            </tr>
          ))}

          {/* "Included on every plan" section header. */}
          <tr className="border-b border-border bg-bg-secondary">
            <th
              scope="colgroup"
              colSpan={COLUMNS.length + 1}
              className="px-4 py-2 text-left text-xs font-semibold uppercase tracking-wide text-text-secondary"
            >
              {t('includedOnEveryPlan')}
            </th>
          </tr>
          {INCLUDED_ROWS.map((labelKey) => (
            <tr key={labelKey} className="border-b border-border last:border-b-0">
              <th
                scope="row"
                className="px-4 py-2 text-left font-normal text-text-secondary"
              >
                {t(labelKey)}
              </th>
              {COLUMNS.map((col) => {
                const isCurrent = highlightPlan === col.plan;
                return (
                  <td
                    key={col.plan}
                    className={cn(
                      'px-4 py-2 text-center',
                      isCurrent && 'bg-[var(--tone-brand-bg)]',
                    )}
                  >
                    <CellValue
                      value
                      literals={literals}
                      includedAria={includedAria}
                      notIncludedAria={notIncludedAria}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        </table>
      </div>
    </div>
  );
}
