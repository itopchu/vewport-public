'use client';

/**
 * WorkflowStepper — persistent wayfinder for the brick → wall → house
 * build flow (Media → Designs → Playlists → Screens → Schedules).
 *
 * Mounted in the dashboard shell directly under <Topbar /> on every
 * BUILD/COMPOSE/OPERATE page. The dashboard home, account pages,
 * and insights pages opt out (gated by `isOnWorkflowRoute` in the
 * dashboard layout). Even on those routes the stepper is hidden by
 * default for normal browsing — it only renders when the onboarding
 * tour is active OR the user has pinned it via the topbar's
 * "Show setup checklist" toggle. The persistent strip across the
 * top of every build/compose/operate page was visual debt; it now
 * appears only when its wayfinding actually matters.
 *
 * Visual states per step:
 *   ✓ filled-success  done    (count > 0)
 *   ● filled-brand    current (matches active route)
 *   ○ outlined-muted  pending (count === 0)
 *
 * Layout ladder:
 *   ≥ md  full horizontal stepper, all 5 steps with labels + connectors
 *   < md  3-pill compact form (prev / current / next), tap to jump
 *
 * Total height: ≤ 56 px on mobile, ≤ 64 px on desktop. Sticky under
 * the 56-px topbar (`top-14`) so it stays visible while page content
 * scrolls below it.
 */

import Link from 'next/link';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useWorkflowProgress, type WorkflowStage } from '@/hooks/useWorkflowProgress';
import { cn } from '@/lib/utils';

type StepKind = 'done' | 'current' | 'pending' | 'loading';

function kindOf(stage: WorkflowStage, isLoading: boolean): StepKind {
  if (isLoading && stage.count === null) return 'loading';
  if (stage.isCurrent) return 'current';
  if (stage.isComplete) return 'done';
  return 'pending';
}

// --- Circle marker -----------------------------------------------------

interface MarkerProps {
  kind: StepKind;
  /** Numeric position label (1-based) shown for pending steps so the
   *  flow order is readable even when nothing is filled in yet. */
  position: number;
}

function Marker({ kind, position }: MarkerProps): JSX.Element {
  if (kind === 'loading') {
    return (
      <span
        aria-hidden
        className="block h-6 w-6 shrink-0 rounded-full bg-[color:var(--surface-2)] animate-pulse"
      />
    );
  }
  if (kind === 'done') {
    return (
      <span
        aria-hidden
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--success-500)] text-white shadow-[0_0_0_3px_color-mix(in_oklch,var(--success-500)_18%,transparent)]"
      >
        <Check className="h-3.5 w-3.5" strokeWidth={3} />
      </span>
    );
  }
  if (kind === 'current') {
    return (
      <span
        aria-hidden
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--accent)] text-[color:var(--accent-on)] shadow-[0_0_0_3px_color-mix(in_oklch,var(--accent)_22%,transparent)]"
      >
        <span className="block h-2 w-2 rounded-full bg-[color:var(--accent-on)]" />
      </span>
    );
  }
  // pending — hollow circle with the step number inside, kept readable
  // (text-2 not text-3) so the un-done stages are still legible.
  return (
    <span
      aria-hidden
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[color:var(--border-2)] bg-transparent text-3xs font-semibold tabular-nums text-[color:var(--text-3)]"
    >
      {position}
    </span>
  );
}

// --- Desktop step ------------------------------------------------------

interface StepProps {
  stage: WorkflowStage;
  kind: StepKind;
  position: number;
  /** Pre-resolved translated label (e.g. `nav.<stage.id>`). Passed
   *  as a prop so the inner step components stay hook-free and the
   *  parent owns the single `useTranslations` call. */
  label: string;
  /** Pre-resolved translated pillar (e.g. `nav.sections.<pillar>`). */
  pillar: string;
}

function DesktopStep({ stage, kind, position, label, pillar }: StepProps): JSX.Element {
  return (
    <Link
      href={stage.href}
      data-testid={'workflow-stepper-step-' + stage.id}
      data-state={kind}
      aria-current={kind === 'current' ? 'step' : undefined}
      className={cn(
        'group inline-flex items-center gap-2 rounded-md px-3 py-1.5 transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
        kind === 'current' && 'bg-[color:var(--accent-soft)]',
        kind !== 'current' && 'hover:bg-[color:color-mix(in_oklch,var(--surface-2)_55%,transparent)]',
      )}
    >
      <Marker kind={kind} position={position} />
      <span className="flex flex-col leading-tight">
        <span
          className={cn(
            'text-sm font-medium',
            kind === 'current' && 'text-[color:var(--text-1)]',
            kind === 'done' && 'text-[color:var(--text-2)]',
            kind === 'pending' && 'text-[color:var(--text-3)] group-hover:text-[color:var(--text-2)]',
            kind === 'loading' && 'text-[color:var(--text-3)]',
          )}
        >
          {label}
        </span>
        {/* Pillar tag is rendered as a tiny eyebrow on lg+ — gives the
            "BUILD / COMPOSE / OPERATE" mental model without bloating
            the stepper on smaller desktops. */}
        <span className="hidden text-4xs font-semibold uppercase tracking-wider text-[color:var(--text-3)] lg:block">
          {pillar}
        </span>
      </span>
    </Link>
  );
}

interface ConnectorProps {
  /** True when the step BEFORE this connector is done OR current. */
  filled: boolean;
}

function Connector({ filled }: ConnectorProps): JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'h-px flex-1 min-w-[0.75rem] transition-colors',
        filled ? 'bg-[color:var(--accent)]' : 'bg-[color:var(--border-2)]',
      )}
    />
  );
}

// --- Mobile compact pill row ------------------------------------------

interface CompactStepProps {
  stage: WorkflowStage;
  kind: StepKind;
  position: number;
  /** Pre-resolved translated label (parent owns the `useTranslations` call). */
  label: string;
}

function CompactStep({ stage, kind, position, label }: CompactStepProps): JSX.Element {
  return (
    <Link
      href={stage.href}
      data-testid={'workflow-stepper-step-' + stage.id}
      data-state={kind}
      aria-current={kind === 'current' ? 'step' : undefined}
      className={cn(
        'inline-flex min-w-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
        kind === 'current' &&
          'border-[color:var(--accent)] bg-[color:var(--accent-soft)] text-[color:var(--text-1)]',
        kind === 'done' && 'border-[color:var(--border-1)] bg-[color:var(--surface-2)] text-[color:var(--text-2)]',
        kind === 'pending' && 'border-[color:var(--border-2)] bg-transparent text-[color:var(--text-3)]',
        kind === 'loading' && 'border-[color:var(--border-1)] bg-[color:var(--surface-2)] text-[color:var(--text-3)]',
      )}
    >
      <Marker kind={kind} position={position} />
      <span className="truncate">{label}</span>
    </Link>
  );
}

/**
 * Pick a 3-step window around the current stage:
 *  - mid-flow: prev / current / next
 *  - at start: current / next / next+1
 *  - at end:   prev-1 / prev / current
 */
function pickCompactWindow<T>(stages: T[], currentIndex: number): T[] {
  if (stages.length <= 3) return stages;
  if (currentIndex <= 0) return stages.slice(0, 3);
  if (currentIndex >= stages.length - 1) return stages.slice(stages.length - 3);
  return stages.slice(currentIndex - 1, currentIndex + 2);
}

// --- Container ---------------------------------------------------------

export function WorkflowStepper(): JSX.Element {
  const t = useTranslations();
  const tWorkflow = useTranslations('workflow');
  const { stages, currentIndex, isLoading } = useWorkflowProgress();

  // Index of the rightmost "lit" step — current beats done. The
  // connector line is filled UP TO this index so the user reads
  // progress as a left-to-right fill.
  const fillUpTo = currentIndex >= 0
    ? currentIndex
    : stages.reduce((acc, s, i) => (s.isComplete ? Math.max(acc, i) : acc), -1);

  const compactWindow = pickCompactWindow(stages, currentIndex >= 0 ? currentIndex : 0);

  // Stage labels live alongside the sidebar nav (`nav.<id>`) so the
  // two never drift — the stage `id` IS the nav key by construction
  // (see useWorkflowProgress STAGE_ORDER). Pillars live under
  // `nav.sections.<pillar>` for the same reason.
  const labelFor = (stage: WorkflowStage): string => t(`nav.${stage.id}`);
  const pillarFor = (stage: WorkflowStage): string =>
    t(`nav.sections.${stage.pillar.toLowerCase()}`);

  return (
    <nav
      aria-label={tWorkflow('ariaProgress')}
      data-testid="workflow-stepper"
      className="sticky top-[calc(3.5rem+var(--safe-top))] z-10 border-b border-[color:var(--border-1)] bg-[color:var(--surface-1)]"
    >
      {/* Mobile compact row (< md). max-h ~56 px including padding. */}
      <div className="md:hidden">
        <div
          className="flex items-center gap-1.5 overflow-x-auto px-3 py-2"
          data-testid="workflow-stepper-current"
        >
          {compactWindow.map((stage) => {
            const k = kindOf(stage, isLoading);
            // 1-based position within the FULL stages list, not the window —
            // so users always see "step 3 of 5" semantics on the pending dots.
            const pos = stages.findIndex((s) => s.id === stage.id) + 1;
            return (
              <CompactStep
                key={stage.id}
                stage={stage}
                kind={k}
                position={pos}
                label={labelFor(stage)}
              />
            );
          })}
        </div>
      </div>

      {/* Desktop horizontal stepper (≥ md). max-h ~64 px including padding. */}
      <div className="hidden md:block">
        <ol className="mx-auto flex w-full max-w-6xl items-center gap-1 px-4 py-2 lg:px-6">
          {stages.map((stage, i) => {
            const k = kindOf(stage, isLoading);
            return (
              <li key={stage.id} className="flex flex-1 items-center gap-1 last:flex-initial">
                <DesktopStep
                  stage={stage}
                  kind={k}
                  position={i + 1}
                  label={labelFor(stage)}
                  pillar={pillarFor(stage)}
                />
                {i < stages.length - 1 ? <Connector filled={i < fillUpTo} /> : null}
              </li>
            );
          })}
        </ol>
      </div>
    </nav>
  );
}
