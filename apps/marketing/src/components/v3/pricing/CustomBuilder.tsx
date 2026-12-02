'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';
import { buttonVariants } from '@/components/v3/button-variants';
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

/**
 * The build-your-own Custom calculator. The math is identical to production —
 * `computeBuilder`/`clampBuilderConfig`, screens × €5, 5 GB bundled per screen,
 * unlimited team members on every plan (seats are not a dial — they are never
 * billed). The only icons are the stepper +/− glyphs (functional — more compact
 * than the words "increase"/"decrease"). Screen/storage data-testids are
 * unchanged; the former seat-dial testids are gone with the seat concept.
 */
export function CustomBuilder(): JSX.Element {
  const [screens, setScreens] = useState(3);

  const breakdown = useMemo(() => computeBuilder({ screens }), [screens]);

  const setScreensClamped = (next: number): void => {
    setScreens(Math.min(BUILDER_MAX_SCREENS, Math.max(BUILDER_MIN_SCREENS, next)));
  };

  const registerHref = siteConfig.links.register();
  const ctaHref = `${registerHref}${registerHref.includes('?') ? '&' : '?'}plan=custom&screens=${screens}`;

  return (
    <section
      id="custom-builder"
      className="scroll-mt-20 border-t border-line/60 bg-bg-base"
    >
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead
          eyebrow="Custom plan"
          title="Build a plan that fits your usage exactly."
          lead={`One dial, no fine print. €${BUILDER_SCREEN_FEE} per screen — each screen brings ${BUILDER_STORAGE_PER_SCREEN_GB} GB of storage with it. Team members are unlimited, and every feature is already included.`}
        />

        <div
          data-testid="custom-builder"
          className="mt-8 grid gap-4 sm:gap-5 lg:grid-cols-[1fr_22rem]"
        >
          <div className="space-y-5">
            <Stepper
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

            <Panel className="p-5 sm:p-7">
              <h3 className="t-card-title text-ink-1">What your Custom plan gives you</h3>
              <dl className="mt-5 grid grid-cols-3 gap-4">
                <SummaryStat label="Screens" value={`${screens}`} testId="summary-screens" />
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
              <p className="mt-4 text-xs text-ink-3">
                Storage scales with screens — {BUILDER_STORAGE_PER_SCREEN_GB} GB per
                screen, bundled in. It is never billed separately, and neither is
                your team — invite as many people as you like.
              </p>
            </Panel>
          </div>

          <aside className="order-first lg:order-none lg:sticky lg:top-20 lg:self-start">
            <Panel emphasis className="bg-accent-soft p-5 sm:p-7">
              <div className="t-label text-ink-3">Your monthly total</div>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="t-stat tnum text-ink-1" data-testid="builder-total">
                  {formatEur(breakdown.monthlyTotal)}
                </span>
                <span className="text-sm text-ink-3">/ month</span>
              </div>
              <p className="mt-1.5 text-xs text-ink-3">
                Billed monthly. Change screens anytime — the price tracks your
                plan exactly.
              </p>

              <ul className="mt-5 space-y-2 text-sm">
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
                href={ctaHref}
                data-testid="builder-cta"
                className={buttonVariants({
                  variant: 'primary',
                  className: 'mt-6 w-full',
                })}
              >
                Start with Custom
              </Link>

              <p className="mt-3 text-center text-xs text-ink-3">
                Self-serve — no sales call. Every feature is included on Custom,
                same as every plan.
              </p>
            </Panel>
          </aside>
        </div>

        <p className="mx-auto mt-8 max-w-prose text-center text-xs tnum text-ink-3">
          Pricing is simply {formatEur(BUILDER_SCREEN_FEE)} × screens. Storage (
          {BUILDER_STORAGE_PER_SCREEN_GB} GB per screen), unlimited team members,
          and all features come with it. All prices EUR.
        </p>
      </div>
    </section>
  );
}

interface StepperProps {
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

function Stepper({
  title,
  hint,
  value,
  min,
  max,
  unitLabel,
  priceLabel,
  onChange,
  testId,
}: StepperProps): JSX.Element {
  const atMin = value <= min;
  const atMax = value >= max;
  return (
    <div data-testid={testId}>
      <Panel className="p-5 sm:p-7">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="t-card-title text-ink-1">{title}</h3>
        <span className="text-sm tnum text-ink-3">{priceLabel}</span>
      </div>
      <p className="mt-1 text-sm text-ink-3">{hint}</p>
      <div className="mt-4 flex items-center gap-3">
        <StepButton
          label={`Decrease ${title.toLowerCase()}`}
          glyph="−"
          disabled={atMin}
          onClick={() => onChange(value - 1)}
          testId={`${testId}-decrement`}
        />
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
          data-testid={`${testId}-input`}
          className="h-11 w-20 rounded-md border border-line bg-bg-elevated text-center font-display text-lg font-semibold tnum text-ink-1 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring"
        />
        <StepButton
          label={`Increase ${title.toLowerCase()}`}
          glyph="+"
          disabled={atMax}
          onClick={() => onChange(value + 1)}
          testId={`${testId}-increment`}
        />
        <span className="text-sm text-ink-2">{unitLabel}</span>
      </div>
      </Panel>
    </div>
  );
}

function StepButton({
  label,
  glyph,
  disabled,
  onClick,
  testId,
}: {
  label: string;
  glyph: '+' | '−';
  disabled: boolean;
  onClick: () => void;
  testId: string;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      data-testid={testId}
      className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-line bg-bg-elevated text-lg leading-none text-ink-1 transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-40"
    >
      <span aria-hidden>{glyph}</span>
    </button>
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
    <div className="rounded-md border border-line bg-bg-elevated px-3 py-3 text-center">
      <dt className="t-label text-ink-3">{label}</dt>
      <dd className="mt-1.5 font-display text-lg font-semibold tnum text-ink-1" data-testid={testId}>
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
      <span className="shrink-0 t-data tnum text-ink-2">
        {freeLabel ?? formatEur(value)}
      </span>
    </li>
  );
}
