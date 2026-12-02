'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Panel } from '@/components/v3/Panel';
import { buttonVariants } from '@/components/v3/button-variants';
import { siteConfig } from '@/lib/site-config';
import {
  BUILDER_MAX_SCREENS,
  BUILDER_MIN_SCREENS,
  BUILDER_SCREEN_FEE,
  computeBuilder,
  formatEur,
} from '@/lib/pricing';

/**
 * ROI / cost calculator — v3 "clean, type-led" skin.
 *
 * The math and inputs are IDENTICAL to production: two honest inputs — the
 * number of screens (a stepper, 1–100) and what the visitor pays today for
 * signage, in euros per month (a plain number they type). The Vewport side is
 * derived from the real pricing model — the Custom builder's screens × €5
 * (`computeBuilder`) — never a fabricated competitor price. Savings are clamped
 * at ≥ 0, so the tool never invents a benefit when the visitor already pays
 * less. Every data-testid is preserved so the e2e/parity suite passes unchanged.
 *
 * The reskin swaps the bespoke `surface-card`/inline-button markup for hairline
 * Panels, token-styled inputs, and the shared `buttonVariants` CTA — no
 * decorative icons; the stepper +/− glyphs are functional.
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
    <section className="section-seam bg-bg-base">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <div
          data-testid="roi-calculator"
          className="grid gap-4 sm:gap-5 lg:grid-cols-[1fr_22rem]"
        >
          {/* Inputs */}
          <div className="space-y-4 sm:space-y-5">
            {/* Screens stepper */}
            <div data-testid="roi-screens">
              <Panel as="div">
                <div className="flex items-baseline justify-between gap-3">
                  <label
                    htmlFor="roi-screens-input"
                    className="t-card-title text-ink-1"
                  >
                    How many screens?
                  </label>
                  <span className="text-sm tnum text-ink-3">€{BUILDER_SCREEN_FEE} each</span>
                </div>
                <p className="mt-1 text-sm text-ink-3">
                  Each connected display is one screen — storage is bundled in.
                </p>
                <div className="mt-4 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setScreensClamped(screens - 1)}
                    disabled={atMin}
                    aria-label="Decrease screens"
                    className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-line bg-bg-elevated text-lg leading-none text-ink-1 transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-40"
                    data-testid="roi-screens-decrement"
                  >
                    <span aria-hidden>−</span>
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
                    className="h-11 w-20 rounded-md border border-line bg-bg-elevated text-center font-display text-lg font-semibold tnum text-ink-1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring"
                    data-testid="roi-screens-input"
                  />
                  <button
                    type="button"
                    onClick={() => setScreensClamped(screens + 1)}
                    disabled={atMax}
                    aria-label="Increase screens"
                    className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-line bg-bg-elevated text-lg leading-none text-ink-1 transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-40"
                    data-testid="roi-screens-increment"
                  >
                    <span aria-hidden>+</span>
                  </button>
                  <span className="text-sm text-ink-2">
                    {screens === 1 ? 'screen' : 'screens'}
                  </span>
                </div>
              </Panel>
            </div>

            {/* Current spend */}
            <div data-testid="roi-current-spend">
              <Panel as="div">
                <label
                  htmlFor="roi-spend-input"
                  className="t-card-title text-ink-1"
                >
                  What do you pay today?
                </label>
                <p className="mt-1 text-sm text-ink-3">
                  Your current signage cost per month, in euros. We don&apos;t
                  assume a number — enter what you actually pay.
                </p>
                <div className="mt-4 flex items-center gap-2">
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
                    className="h-11 w-36 rounded-md border border-line bg-bg-elevated px-3 text-center font-display text-lg font-semibold tnum text-ink-1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring"
                    data-testid="roi-spend-input"
                  />
                  <span className="text-sm text-ink-2">/ month</span>
                </div>
              </Panel>
            </div>

            {/* Side-by-side comparison */}
            <Panel as="div">
              <h3 className="t-card-title text-ink-1">
                Your monthly comparison
              </h3>
              <dl className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 text-center">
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
              <p className="mt-4 text-xs tnum text-ink-3">
                Vewport is {screens} {screens === 1 ? 'screen' : 'screens'} ×
                €{BUILDER_SCREEN_FEE} = {formatEur(vewportMonthly)} / month, flat.
                Every feature is included.
              </p>
            </Panel>
          </div>

          {/* Savings panel — sticks on desktop */}
          <aside className="order-first lg:order-none lg:sticky lg:top-20 lg:self-start">
            <Panel emphasis as="div" className="bg-accent-soft">
              <div className="t-label text-ink-3">Your savings</div>

              {!hasSpend ? (
                <p className="mt-3 text-sm text-ink-2" data-testid="roi-prompt">
                  Enter what you pay today to see your monthly and annual
                  savings with Vewport.
                </p>
              ) : savesMoney ? (
                <>
                  <div className="mt-2 flex items-baseline gap-1.5">
                    <span
                      className="t-stat tnum text-ink-1"
                      data-testid="roi-monthly-savings"
                    >
                      {formatEur(monthlySavings)}
                    </span>
                    <span className="text-sm text-ink-3">/ month saved</span>
                  </div>
                  <p className="mt-1.5 text-sm text-ink-2">
                    That&apos;s{' '}
                    <span
                      className="font-semibold tnum text-ink-1"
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
                    className="mt-2 t-stat tnum text-ink-1"
                    data-testid="roi-monthly-savings"
                  >
                    {formatEur(0)} / month
                  </div>
                  <p className="mt-1.5 text-sm text-ink-2">
                    You&apos;re already at or below {formatEur(vewportMonthly)} a
                    month — but with Vewport every feature is included and
                    pricing stays flat as you grow.
                  </p>
                </>
              )}

              <Link
                href={`${siteConfig.links.register()}?plan=custom&screens=${screens}`}
                className={buttonVariants({ variant: 'primary', className: 'mt-6 w-full' })}
                data-testid="roi-cta"
              >
                Start free
              </Link>

              <p className="mt-3 text-center text-xs tnum text-ink-3">
                Flat €{BUILDER_SCREEN_FEE} per screen. No per-device license, no
                sales call.
              </p>
            </Panel>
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
          ? 'rounded-md border border-accent-ring bg-accent-soft px-3 py-3'
          : 'rounded-md border border-line bg-bg-elevated px-3 py-3'
      }
    >
      <dt className="t-label text-ink-3">{label}</dt>
      <dd
        className={
          'mt-1.5 font-display text-lg font-semibold tnum ' +
          (emphasis ? 'text-accent-fg' : 'text-ink-1')
        }
        data-testid={testId}
      >
        {value}
      </dd>
    </div>
  );
}
