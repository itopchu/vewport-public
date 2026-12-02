'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ArrowRight, Calculator, Minus, Plus } from 'lucide-react';
import { siteConfig } from '@/lib/site-config';
import {
  BUILDER_MAX_SCREENS,
  BUILDER_MIN_SCREENS,
  BUILDER_SCREEN_FEE,
  BUILDER_STORAGE_PER_SCREEN_GB,
  computeBuilder,
  formatEur,
  formatStorageGb,
} from '@/lib/pricing';

export function CustomBuilder(): JSX.Element {
  const [screens, setScreens] = useState(3);

  const breakdown = useMemo(() => computeBuilder({ screens }), [screens]);

  const setScreensClamped = (next: number): void => {
    setScreens(Math.min(BUILDER_MAX_SCREENS, Math.max(BUILDER_MIN_SCREENS, next)));
  };

  return (
    <section
      id="custom-builder"
      className="border-t border-line/60 bg-bg-base scroll-mt-20"
    >
      <div className="mx-auto max-w-screen px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-bg-raised px-3 py-1 font-mono text-xs uppercase tracking-wider text-accent-fg">
            <Calculator className="h-3 w-3" />
            Custom plan
          </span>
          <h2 className="mt-4 font-display text-3xl font-semibold tracking-tight text-ink-1 sm:text-4xl">
            Build a plan that fits your usage exactly.
          </h2>
          <p className="mt-3 text-base text-ink-2">
            One dial, no fine print. €{BUILDER_SCREEN_FEE} per screen — each
            screen brings {BUILDER_STORAGE_PER_SCREEN_GB} GB of storage with it.
            Team members are unlimited, and every feature is already included.
          </p>
        </div>

        <div
          data-testid="custom-builder"
          className="mx-auto mt-8 grid max-w-screen gap-5 lg:grid-cols-[1fr_22rem]"
        >
          {/* Steppers */}
          <div className="space-y-5">
            <StepperSection
              title="Screens"
              hint={`Each connected display is one screen and includes ${BUILDER_STORAGE_PER_SCREEN_GB} GB of storage.`}
              value={screens}
              min={BUILDER_MIN_SCREENS}
              max={BUILDER_MAX_SCREENS}
              unitLabel={screens === 1 ? 'screen' : 'screens'}
              priceLabel={`€${BUILDER_SCREEN_FEE} each`}
              onChange={setScreensClamped}
              testId="dial-screens"
            />

            <div className="surface-card p-5">
              <h3 className="font-display text-base font-semibold text-ink-1">
                What your Custom plan gives you
              </h3>
              <dl className="mt-3 grid grid-cols-3 gap-3 text-center">
                <SummaryStat
                  label="Screens"
                  value={`${screens}`}
                  testId="summary-screens"
                />
                <SummaryStat
                  label="Storage"
                  value={formatStorageGb(breakdown.storageGb)}
                  testId="summary-storage"
                />
                <SummaryStat
                  label="Team members"
                  value="Unlimited"
                  testId="summary-members"
                />
              </dl>
              <p className="mt-3 text-xs text-ink-3">
                Storage scales with screens —{' '}
                {BUILDER_STORAGE_PER_SCREEN_GB} GB per screen, bundled in. It is
                never billed separately, and neither is your team — invite as
                many people as you like.
              </p>
            </div>
          </div>

          {/* Live total panel — sticks on desktop, flows on mobile */}
          <aside className="lg:sticky lg:top-20 lg:self-start">
            <div className="surface-card p-5 shadow-md ring-1 ring-accent-ring">
              <div className="font-mono text-xs uppercase tracking-wider text-ink-3">
                Your monthly total
              </div>
              <div className="mt-1.5 flex items-baseline gap-1">
                <span
                  className="font-display text-3xl font-semibold tracking-tight text-ink-1"
                  data-testid="builder-total"
                >
                  {formatEur(breakdown.monthlyTotal)}
                </span>
                <span className="text-sm text-ink-3">/ month</span>
              </div>
              <p className="mt-0.5 text-xs text-ink-3">
                Billed monthly. Change screens anytime — the price tracks your
                plan exactly.
              </p>

              <ul className="mt-4 space-y-1 text-sm">
                <BreakdownRow
                  label={`${screens} ${screens === 1 ? 'screen' : 'screens'} × ${formatEur(BUILDER_SCREEN_FEE)}`}
                  value={breakdown.screensTotal}
                />
                <BreakdownRow
                  label={`${formatStorageGb(breakdown.storageGb)} storage`}
                  value={0}
                  freeLabel="included"
                />
                <BreakdownRow
                  label="Unlimited team members"
                  value={0}
                  freeLabel="included"
                />
              </ul>

              <Link
                href={`${siteConfig.links.register()}?plan=custom&screens=${screens}`}
                className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-hover"
                data-testid="builder-cta"
              >
                Start with Custom
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>

              <p className="mt-2 text-center text-xs text-ink-3">
                Self-serve — no sales call. Every feature is included on Custom,
                same as every plan.
              </p>
            </div>
          </aside>
        </div>

        <p className="mx-auto mt-6 max-w-prose text-center text-xs text-ink-3">
          Pricing is simply {formatEur(BUILDER_SCREEN_FEE)} × screens. Storage (
          {BUILDER_STORAGE_PER_SCREEN_GB} GB per screen), unlimited team
          members, and all features come with it. All prices EUR.
        </p>
      </div>
    </section>
  );
}

interface StepperSectionProps {
  title: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  unitLabel: string;
  priceLabel: string;
  onChange: (next: number) => void;
  testId: string;
}

function StepperSection({
  title,
  hint,
  value,
  min,
  max,
  unitLabel,
  priceLabel,
  onChange,
  testId,
}: StepperSectionProps): JSX.Element {
  const atMin = value <= min;
  const atMax = value >= max;
  return (
    <div className="surface-card p-5" data-testid={testId}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-display text-base font-semibold text-ink-1">
          {title}
        </h3>
        <span className="text-sm text-ink-3">{priceLabel}</span>
      </div>
      <p className="mt-0.5 text-sm text-ink-3">{hint}</p>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={() => onChange(value - 1)}
          disabled={atMin}
          aria-label={`Decrease ${title.toLowerCase()}`}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-line bg-bg-elevated text-ink-1 transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-40"
          data-testid={`${testId}-decrement`}
        >
          <Minus className="h-4 w-4" aria-hidden="true" />
        </button>
        <input
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={value}
          onChange={(e) => {
            const next = Number.parseInt(e.target.value, 10);
            onChange(Number.isNaN(next) ? min : next);
          }}
          aria-label={`${title} count`}
          className="h-9 w-20 rounded-md border border-line bg-bg-elevated text-center font-display text-lg font-semibold text-ink-1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring"
          data-testid={`${testId}-input`}
        />
        <button
          type="button"
          onClick={() => onChange(value + 1)}
          disabled={atMax}
          aria-label={`Increase ${title.toLowerCase()}`}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-line bg-bg-elevated text-ink-1 transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-40"
          data-testid={`${testId}-increment`}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="text-sm text-ink-2">{unitLabel}</span>
      </div>
    </div>
  );
}

function SummaryStat({
  label,
  value,
  testId,
}: {
  label: string;
  value: string;
  testId: string;
}): JSX.Element {
  return (
    <div className="rounded-lg border border-line bg-bg-elevated px-3 py-2.5">
      <dt className="font-mono text-2xs uppercase tracking-wider text-ink-3">
        {label}
      </dt>
      <dd
        className="mt-1 font-display text-lg font-semibold text-ink-1"
        data-testid={testId}
      >
        {value}
      </dd>
    </div>
  );
}

function BreakdownRow({
  label,
  value,
  freeLabel,
}: {
  label: string;
  value: number;
  freeLabel?: string;
}): JSX.Element {
  return (
    <li className="flex items-center justify-between gap-3 text-ink-2">
      <span className="truncate">{label}</span>
      <span className="shrink-0 font-mono text-xs text-ink-2">
        {freeLabel ?? formatEur(value)}
      </span>
    </li>
  );
}
