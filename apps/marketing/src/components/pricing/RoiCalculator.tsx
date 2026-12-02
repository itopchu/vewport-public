'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ArrowRight, Minus, Plus, TrendingDown } from 'lucide-react';
import { siteConfig } from '@/lib/site-config';
import {
  BUILDER_MAX_SCREENS,
  BUILDER_MIN_SCREENS,
  BUILDER_SCREEN_FEE,
  computeBuilder,
  formatEur,
} from '@/lib/pricing';

/**
 * ROI / cost calculator.
 *
 * Two honest inputs: the number of screens (a stepper, 1–100) and what the
 * visitor pays today for signage, in euros per month (a plain number they
 * type). The Vewport side is derived from the real pricing model — the Custom
 * builder's screens × €5 (`computeBuilder`) — never a fabricated competitor
 * price. Savings are clamped at ≥ 0, so the tool never invents a benefit when
 * the visitor already pays less.
 */

const MAX_SPEND = 100_000; // Sanity ceiling on the typed spend field (EUR/mo).

export function RoiCalculator(): JSX.Element {
  const [screens, setScreens] = useState(10);
  // Empty string = the field hasn't been filled yet; we treat that as "0 today"
  // for the math but keep the input blank so it doesn't show a stray 0.
  const [currentSpendInput, setCurrentSpendInput] = useState('');

  const setScreensClamped = (next: number): void => {
    setScreens(Math.min(BUILDER_MAX_SCREENS, Math.max(BUILDER_MIN_SCREENS, next)));
  };

  const currentMonthly = useMemo(() => {
    const parsed = Number.parseFloat(currentSpendInput);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.min(MAX_SPEND, parsed);
  }, [currentSpendInput]);

  const vewportMonthly = useMemo(
    () => computeBuilder({ screens }).monthlyTotal,
    [screens],
  );

  const monthlySavings = Math.max(0, currentMonthly - vewportMonthly);
  const annualSavings = monthlySavings * 12;
  const hasSpend = currentSpendInput.trim().length > 0 && currentMonthly > 0;
  const savesMoney = monthlySavings > 0;

  const atMin = screens <= BUILDER_MIN_SCREENS;
  const atMax = screens >= BUILDER_MAX_SCREENS;

  return (
    <section className="border-t border-line/60 bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
        <div
          data-testid="roi-calculator"
          className="mx-auto grid max-w-screen gap-5 lg:grid-cols-[1fr_22rem]"
        >
          {/* Inputs */}
          <div className="space-y-5">
            {/* Screens stepper */}
            <div className="surface-card p-5" data-testid="roi-screens">
              <div className="flex items-baseline justify-between gap-3">
                <label
                  htmlFor="roi-screens-input"
                  className="font-display text-base font-semibold text-ink-1"
                >
                  How many screens?
                </label>
                <span className="text-sm text-ink-3">€{BUILDER_SCREEN_FEE} each</span>
              </div>
              <p className="mt-0.5 text-sm text-ink-3">
                Each connected display is one screen — storage is bundled in.
              </p>
              <div className="mt-3 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setScreensClamped(screens - 1)}
                  disabled={atMin}
                  aria-label="Decrease screens"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-line bg-bg-elevated text-ink-1 transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-40"
                  data-testid="roi-screens-decrement"
                >
                  <Minus className="h-4 w-4" aria-hidden="true" />
                </button>
                <input
                  id="roi-screens-input"
                  type="number"
                  inputMode="numeric"
                  min={BUILDER_MIN_SCREENS}
                  max={BUILDER_MAX_SCREENS}
                  value={screens}
                  onChange={(e) => {
                    const next = Number.parseInt(e.target.value, 10);
                    setScreensClamped(Number.isNaN(next) ? BUILDER_MIN_SCREENS : next);
                  }}
                  className="h-9 w-20 rounded-md border border-line bg-bg-elevated text-center font-display text-lg font-semibold text-ink-1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring"
                  data-testid="roi-screens-input"
                />
                <button
                  type="button"
                  onClick={() => setScreensClamped(screens + 1)}
                  disabled={atMax}
                  aria-label="Increase screens"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-line bg-bg-elevated text-ink-1 transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-40"
                  data-testid="roi-screens-increment"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                </button>
                <span className="text-sm text-ink-2">
                  {screens === 1 ? 'screen' : 'screens'}
                </span>
              </div>
            </div>

            {/* Current spend */}
            <div className="surface-card p-5" data-testid="roi-current-spend">
              <label
                htmlFor="roi-spend-input"
                className="font-display text-base font-semibold text-ink-1"
              >
                What do you pay today?
              </label>
              <p className="mt-0.5 text-sm text-ink-3">
                Your current signage cost per month, in euros. We don&apos;t
                assume a number — enter what you actually pay.
              </p>
              <div className="mt-3 flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="font-display text-lg font-semibold text-ink-3"
                >
                  €
                </span>
                <input
                  id="roi-spend-input"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={MAX_SPEND}
                  step="1"
                  placeholder="0"
                  value={currentSpendInput}
                  onChange={(e) => setCurrentSpendInput(e.target.value)}
                  aria-label="Current monthly spend in euros"
                  className="h-9 w-36 rounded-md border border-line bg-bg-elevated px-3 text-center font-display text-lg font-semibold text-ink-1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring"
                  data-testid="roi-spend-input"
                />
                <span className="text-sm text-ink-2">/ month</span>
              </div>
            </div>

            {/* Side-by-side comparison */}
            <div className="surface-card p-5">
              <h3 className="font-display text-base font-semibold text-ink-1">
                Your monthly comparison
              </h3>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-center">
                <CompareStat
                  label="You pay today"
                  value={hasSpend ? formatEur(currentMonthly) : '—'}
                  testId="roi-today"
                />
                <CompareStat
                  label="With Vewport"
                  value={formatEur(vewportMonthly)}
                  testId="roi-vewport"
                  emphasis
                />
              </dl>
              <p className="mt-3 text-xs text-ink-3">
                Vewport is {screens} {screens === 1 ? 'screen' : 'screens'} ×
                €{BUILDER_SCREEN_FEE} = {formatEur(vewportMonthly)} / month, flat.
                Every feature is included.
              </p>
            </div>
          </div>

          {/* Savings panel — sticks on desktop */}
          <aside className="lg:sticky lg:top-20 lg:self-start">
            <div className="surface-card p-5 shadow-md ring-1 ring-accent-ring">
              <div className="inline-flex items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-ink-3">
                <TrendingDown className="h-3.5 w-3.5" aria-hidden="true" />
                Your savings
              </div>

              {!hasSpend ? (
                <p className="mt-3 text-sm text-ink-2" data-testid="roi-prompt">
                  Enter what you pay today to see your monthly and annual
                  savings with Vewport.
                </p>
              ) : savesMoney ? (
                <>
                  <div className="mt-1.5 flex items-baseline gap-1">
                    <span
                      className="font-display text-3xl font-semibold tracking-tight text-ink-1"
                      data-testid="roi-monthly-savings"
                    >
                      {formatEur(monthlySavings)}
                    </span>
                    <span className="text-sm text-ink-3">/ month saved</span>
                  </div>
                  <p className="mt-0.5 text-sm text-ink-2">
                    That&apos;s{' '}
                    <span
                      className="font-semibold text-ink-1"
                      data-testid="roi-annual-savings"
                    >
                      {formatEur(annualSavings)}
                    </span>{' '}
                    a year back in your budget.
                  </p>
                </>
              ) : (
                <>
                  <div
                    className="mt-1.5 font-display text-2xl font-semibold tracking-tight text-ink-1"
                    data-testid="roi-monthly-savings"
                  >
                    {formatEur(0)} / month
                  </div>
                  <p className="mt-0.5 text-sm text-ink-2">
                    You&apos;re already at or below {formatEur(vewportMonthly)} a
                    month — but with Vewport every feature is included and
                    pricing stays flat as you grow.
                  </p>
                </>
              )}

              <Link
                href={`${siteConfig.links.register()}?plan=custom&screens=${screens}`}
                className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                data-testid="roi-cta"
              >
                Start free
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>

              <p className="mt-2 text-center text-xs text-ink-3">
                Flat €{BUILDER_SCREEN_FEE} per screen. No per-device license, no
                sales call.
              </p>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}

function CompareStat({
  label,
  value,
  testId,
  emphasis,
}: {
  label: string;
  value: string;
  testId: string;
  emphasis?: boolean;
}): JSX.Element {
  return (
    <div
      className={
        emphasis
          ? 'rounded-lg border border-accent-ring bg-accent-soft px-3 py-2.5'
          : 'rounded-lg border border-line bg-bg-elevated px-3 py-2.5'
      }
    >
      <dt className="font-mono text-2xs uppercase tracking-wider text-ink-3">
        {label}
      </dt>
      <dd
        className={
          'mt-1 font-display text-lg font-semibold ' +
          (emphasis ? 'text-accent-fg' : 'text-ink-1')
        }
        data-testid={testId}
      >
        {value}
      </dd>
    </div>
  );
}
