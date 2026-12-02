'use client';

/**
 * WelcomeDialog — the first-run welcome questionnaire for a new org owner.
 *
 * A 5-step wizard rendered in the shared Radix Dialog primitive:
 *   0. Language       (10 options — which language to run the dashboard in)
 *   1. Use case       (7 options — the sector the org operates in)
 *   2. Goals          (5 options, MULTI-select — the jobs the screens do)
 *   3. Screen scale   (4 options — rough fleet size)
 *   4. Content source (4 options — how the owner wants to start, incl. "none")
 *
 * The welcome explanation (DialogDescription) is shown ONCE, on step 0 —
 * later steps carry only their own question + one-line description, so the
 * owner just moves through the selections in sequence.
 *
 * Step 0 is an explicit language picker. A first-time visitor may have arrived
 * with the wrong locale (no marketing `?lng=` hand-off, no cookie), so before
 * asking anything else we let them pick their language — selecting one persists
 * it via `setLocaleAction`, whose `revalidatePath` re-renders the rest of the
 * dialog (and the tour that follows) in the chosen language.
 *
 * The final step chooses the path:
 *   - 'samples'    → seed the tailored workspace and browse it (nav tour).
 *   - 'own_guided' → seed nothing; launch the guided BUILD walkthrough.
 *   - 'both'       → seed the samples AND launch the guided build.
 *   - 'none'       → seed nothing, launch nothing — straight to the dashboard
 *     (the answers are still recorded, unlike a skip).
 *
 * The seed half maps onto the existing `seedSamples` flag
 * ('samples'/'both' → true, 'own_guided'/'none' → false); the tour half is
 * decided by the launcher, which `onDone` hands the chosen source to. A
 * successful seed shows the SeededSampleSummary success panel first; the
 * build-only and none paths skip the panel and hand off straight away.
 *
 * Every string flows through useTranslations('onboarding'); the option grids
 * are keyboard-operable radio groups and the primary CTA disables + shows a
 * spinner while the mutation is in flight. Mutation errors surface inline
 * (never swallowed) and leave the wizard open so the owner can retry.
 */

import { useState, useTransition, type ReactElement } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  Building2,
  CalendarRange,
  Check,
  GraduationCap,
  HeartPulse,
  Loader2,
  Megaphone,
  MonitorSmartphone,
  Sparkles,
  Store,
  Tags,
  UsersRound,
  UtensilsCrossed,
  Map as MapIcon,
  Layers,
  LayoutDashboard,
  PackageOpen,
  Compass,
  Wand2,
  type LucideIcon,
} from 'lucide-react';
import {
  OnboardingGoal,
  OnboardingScreenScale,
  OnboardingUseCase,
  type OnboardingContentSource,
  type OnboardingProfile,
  type SeededSampleSummary,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { useCompleteOnboarding, useSkipOnboarding } from '@/hooks/useOnboarding';
import { setLocaleAction } from '@/i18n/actions';
import { LOCALES, LOCALE_LABELS, type Locale } from '@/i18n/routing';
import { cn } from '@/lib/utils';

interface WelcomeDialogProps {
  /** Controls visibility. The launcher owns this and only opens for owners. */
  open: boolean;
  /**
   * Called when the welcome is finished or skipped. The launcher uses it to
   * (a) close the dialog and (b) hand off to the right tour. The argument is
   * the content-source path the owner chose ('samples' browses via the nav
   * tour; 'own_guided'/'both' launch the guided build) or 'skip' when they
   * dismissed without answering. Always invoked exactly once per resolution.
   */
  onDone: (source: OnboardingContentSource | 'skip') => void;
}

/** One selectable option in a wizard step: a value, an icon, and an i18n key. */
interface Option<T extends string> {
  value: T;
  icon: LucideIcon;
  /** Sub-key under `onboarding.<step>.options.*`. */
  labelKey: string;
}

const USE_CASE_OPTIONS: ReadonlyArray<Option<OnboardingUseCase>> = [
  { value: OnboardingUseCase.RETAIL, icon: Store, labelKey: 'retail' },
  { value: OnboardingUseCase.HOSPITALITY, icon: UtensilsCrossed, labelKey: 'hospitality' },
  { value: OnboardingUseCase.OFFICE, icon: Building2, labelKey: 'office' },
  { value: OnboardingUseCase.HEALTHCARE, icon: HeartPulse, labelKey: 'healthcare' },
  { value: OnboardingUseCase.EDUCATION, icon: GraduationCap, labelKey: 'education' },
  { value: OnboardingUseCase.EVENTS, icon: CalendarRange, labelKey: 'events' },
  { value: OnboardingUseCase.OTHER, icon: Layers, labelKey: 'other' },
];

const GOAL_OPTIONS: ReadonlyArray<Option<OnboardingGoal>> = [
  { value: OnboardingGoal.MENUS, icon: UtensilsCrossed, labelKey: 'menus' },
  { value: OnboardingGoal.PROMOTIONS, icon: Tags, labelKey: 'promotions' },
  { value: OnboardingGoal.WAYFINDING, icon: MapIcon, labelKey: 'wayfinding' },
  { value: OnboardingGoal.INTERNAL_COMMS, icon: UsersRound, labelKey: 'internalComms' },
  { value: OnboardingGoal.ANNOUNCEMENTS, icon: Megaphone, labelKey: 'announcements' },
];

const SCALE_OPTIONS: ReadonlyArray<Option<OnboardingScreenScale>> = [
  { value: OnboardingScreenScale.ONE, icon: MonitorSmartphone, labelKey: 'one' },
  { value: OnboardingScreenScale.SMALL, icon: MonitorSmartphone, labelKey: 'small' },
  { value: OnboardingScreenScale.MEDIUM, icon: MonitorSmartphone, labelKey: 'medium' },
  { value: OnboardingScreenScale.LARGE, icon: MonitorSmartphone, labelKey: 'large' },
];

const CONTENT_SOURCE_OPTIONS: ReadonlyArray<Option<OnboardingContentSource>> = [
  { value: 'samples', icon: PackageOpen, labelKey: 'samples' },
  { value: 'own_guided', icon: Compass, labelKey: 'ownGuided' },
  { value: 'both', icon: Wand2, labelKey: 'both' },
  { value: 'none', icon: LayoutDashboard, labelKey: 'none' },
];

const TOTAL_STEPS = 5;

export function WelcomeDialog({ open, onDone }: WelcomeDialogProps): ReactElement {
  const t = useTranslations('onboarding');
  const activeLocale = useLocale() as Locale;
  const [localePending, startLocaleTransition] = useTransition();

  const [step, setStep] = useState(0);
  const [useCase, setUseCase] = useState<OnboardingUseCase | null>(null);
  // Multi-select: every job the owner picks, in pick order (first = primary).
  const [goals, setGoals] = useState<OnboardingGoal[]>([]);
  const [screenScale, setScreenScale] = useState<OnboardingScreenScale | null>(
    null,
  );
  const [contentSource, setContentSource] =
    useState<OnboardingContentSource | null>(null);
  const [seeded, setSeeded] = useState<SeededSampleSummary | null>(null);

  const completeMutation = useCompleteOnboarding();
  const skipMutation = useSkipOnboarding();

  const pending = completeMutation.isPending || skipMutation.isPending;
  const error = completeMutation.error ?? skipMutation.error;
  const showSuccess = seeded !== null;

  const primaryGoal = goals[0] ?? null;
  const profile: OnboardingProfile | null =
    useCase && primaryGoal && screenScale && contentSource
      ? { useCase, goal: primaryGoal, goals, screenScale, contentSource }
      : null;

  // Step 0 (language) is always satisfiable — a locale is always active (the
  // request resolved one), so the user can advance without changing it.
  const stepValid =
    step === 0 ||
    (step === 1 && useCase !== null) ||
    (step === 2 && goals.length > 0) ||
    (step === 3 && screenScale !== null) ||
    (step === 4 && contentSource !== null);

  // Switching language re-renders the whole dialog (and the tour that follows)
  // in the chosen catalog. `setLocaleAction` persists the cookie + revalidates;
  // no client `router.refresh()` (ST-12) — revalidatePath is the sole switch.
  const handleLocaleSelect = (next: Locale): void => {
    if (next === activeLocale || localePending) return;
    startLocaleTransition(() => {
      void setLocaleAction(next);
    });
  };

  const handleNext = (): void => {
    if (step < TOTAL_STEPS - 1) setStep((s) => s + 1);
  };

  const handleBack = (): void => {
    if (step > 0) setStep((s) => s - 1);
  };

  // Toggle one goal in/out of the multi-select, preserving pick order (the
  // first-picked goal is the PRIMARY one persisted as `profile.goal`).
  const handleToggleGoal = (value: OnboardingGoal): void => {
    setGoals((current) =>
      current.includes(value)
        ? current.filter((g) => g !== value)
        : [...current, value],
    );
  };

  // Finish the questionnaire: persist the answers, seeding samples only when
  // the owner asked for them ('samples'/'both'; 'own_guided' and 'none' seed
  // nothing). When seeding produced a summary AND the owner wants to browse it
  // we show the success panel; otherwise (build-only / none paths, or a
  // zero-cap plan that seeded nothing) we hand off straight away.
  const handleFinish = (): void => {
    if (!profile) return;
    const source = profile.contentSource ?? 'samples';
    completeMutation.mutate(
      { profile, seedSamples: source === 'samples' || source === 'both' },
      {
        onSuccess: (result) => {
          if (result.seeded && source === 'samples') {
            // Samples-only path: celebrate the seeded workspace, then the
            // SuccessPanel's CTA hands off (to the nav tour) via onDone.
            setSeeded(result.seeded);
          } else {
            // 'own_guided'/'none' (nothing seeded) or 'both' (seeded, but we
            // go straight into the guided build rather than dwell on a
            // summary), or a zero-cap seed that produced nothing — hand off.
            onDone(source);
          }
        },
      },
    );
  };

  const handleSkip = (): void => {
    skipMutation.mutate(undefined, { onSuccess: () => onDone('skip') });
  };

  // The dialog is dismissible only via the explicit CTAs / skip — closing
  // it any other way still resolves the welcome (the launcher must never
  // re-open it once it has been shown), so a stray Esc / overlay click is
  // treated as "Skip for now".
  const handleOpenChange = (next: boolean): void => {
    if (!next && !pending && !showSuccess) {
      handleSkip();
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-xl"
        data-testid="welcome-dialog"
        onInteractOutside={(e) => {
          // Don't let an accidental outside-click dismiss mid-mutation or on
          // the success panel; the buttons own those transitions.
          if (pending || showSuccess) e.preventDefault();
        }}
      >
        {showSuccess && seeded ? (
          <SuccessPanel seeded={seeded} onDone={() => onDone('samples')} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[color:var(--accent-soft)] text-[color:var(--tone-brand-fg)]">
                  <Sparkles className="h-4 w-4" aria-hidden />
                </span>
                {t('dialog.title')}
              </DialogTitle>
              {/* The welcome explanation appears ONCE, on the first step —
                  after that each step carries only its own question, so the
                  owner just moves through the selections. */}
              {step === 0 && (
                <DialogDescription>{t('dialog.subtitle')}</DialogDescription>
              )}
            </DialogHeader>

            <ProgressDots step={step} total={TOTAL_STEPS} />

            <div className="min-h-0">
              {step === 0 && (
                <LanguageStep
                  title={t('language.title')}
                  description={t('language.description')}
                  active={activeLocale}
                  pending={localePending}
                  onSelect={handleLocaleSelect}
                />
              )}
              {step === 1 && (
                <OptionGroup
                  legend={t('useCase.legend')}
                  description={t('useCase.description')}
                  options={USE_CASE_OPTIONS}
                  groupKey="useCase"
                  selected={useCase}
                  onSelect={setUseCase}
                />
              )}
              {step === 2 && (
                <OptionGroup
                  legend={t('goal.legend')}
                  description={t('goal.description')}
                  options={GOAL_OPTIONS}
                  groupKey="goal"
                  selected={goals}
                  onSelect={handleToggleGoal}
                  multi
                />
              )}
              {step === 3 && (
                <OptionGroup
                  legend={t('scale.legend')}
                  description={t('scale.description')}
                  options={SCALE_OPTIONS}
                  groupKey="scale"
                  selected={screenScale}
                  onSelect={setScreenScale}
                />
              )}
              {step === 4 && (
                <OptionGroup
                  legend={t('source.legend')}
                  description={t('source.description')}
                  options={CONTENT_SOURCE_OPTIONS}
                  groupKey="source"
                  selected={contentSource}
                  onSelect={setContentSource}
                />
              )}
            </div>

            {error && (
              <p
                role="alert"
                data-testid="welcome-error"
                className="rounded-md border border-status-error/40 bg-[color:var(--tone-error-bg)] px-3 py-2 text-sm text-[color:var(--tone-error-fg)]"
              >
                {t('errors.failed')}
              </p>
            )}

            <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <Button
                variant="link"
                size="sm"
                onClick={handleSkip}
                disabled={pending}
                data-testid="welcome-skip"
                className="self-start"
              >
                {t('dialog.skip')}
              </Button>

              <div className="flex items-center justify-end gap-2">
                {step > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleBack}
                    disabled={pending}
                    data-testid="welcome-back"
                  >
                    {t('dialog.back')}
                  </Button>
                )}
                {step < TOTAL_STEPS - 1 ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={handleNext}
                    disabled={!stepValid || pending || localePending}
                    data-testid="welcome-next"
                  >
                    {t('dialog.next')}
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={handleFinish}
                    disabled={!profile || pending}
                    data-testid="welcome-seed"
                  >
                    {pending && (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    )}
                    {pending
                      ? t('dialog.finishing')
                      : contentSource === 'own_guided'
                        ? t('dialog.buildCta')
                        : contentSource === 'none'
                          ? t('dialog.finishCta')
                          : t('dialog.seedCta')}
                  </Button>
                )}
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Step indicator — a row of dots, the current one filled. */
function ProgressDots({
  step,
  total,
}: {
  step: number;
  total: number;
}): ReactElement {
  const t = useTranslations('onboarding');
  return (
    <div
      className="flex items-center gap-2"
      role="status"
      aria-label={t('dialog.stepProgress', { current: step + 1, total })}
    >
      {Array.from({ length: total }).map((_, i) => (
        <span
          key={i}
          aria-hidden
          className={cn(
            'h-1.5 rounded-full transition-all duration-300',
            i === step
              ? 'w-6 bg-[color:var(--accent)]'
              : i < step
                ? 'w-1.5 bg-[color:var(--accent)]'
                : 'w-1.5 bg-[color:var(--surface-3)]',
          )}
        />
      ))}
      <span className="ml-1 text-xs font-medium text-[color:var(--text-3)]">
        {t('dialog.stepProgress', { current: step + 1, total })}
      </span>
    </div>
  );
}

/**
 * A keyboard-operable grid of icon options for one wizard step. Single-select
 * renders radio semantics; `multi` switches to checkbox semantics (the goal
 * step, where several jobs can apply at once).
 */
function OptionGroup<T extends string>({
  legend,
  description,
  options,
  groupKey,
  selected,
  onSelect,
  multi = false,
}: {
  legend: string;
  /** One-line step description, shown once under the question. */
  description: string;
  options: ReadonlyArray<Option<T>>;
  /** Namespace under `onboarding.<groupKey>.options.*`. */
  groupKey: 'useCase' | 'goal' | 'scale' | 'source';
  /** The single selection, or (when `multi`) every selected value. */
  selected: T | null | readonly T[];
  onSelect: (value: T) => void;
  multi?: boolean;
}): ReactElement {
  const t = useTranslations(`onboarding.${groupKey}.options`);
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium text-[color:var(--text-2)]">
        {legend}
      </legend>
      <p className="mb-3 text-xs text-[color:var(--text-3)]">{description}</p>
      <div
        role={multi ? 'group' : 'radiogroup'}
        className="grid grid-cols-2 gap-2 sm:grid-cols-3"
        data-testid={`welcome-options-${groupKey}`}
      >
        {options.map((opt) => {
          const Icon = opt.icon;
          const isSelected = Array.isArray(selected)
            ? (selected as readonly T[]).includes(opt.value)
            : selected === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role={multi ? 'checkbox' : 'radio'}
              aria-checked={isSelected}
              data-testid={`welcome-option-${opt.value}`}
              onClick={() => onSelect(opt.value)}
              className={cn(
                'group flex items-center gap-2.5 rounded-lg border p-3 text-left transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
                isSelected
                  ? 'border-[color:var(--accent)] bg-[color:var(--accent-soft)]'
                  : 'border-[color:var(--border-1)] bg-[color:var(--surface-1)] hover:border-[color:var(--border-2)] hover:bg-[color:var(--surface-2)]',
              )}
            >
              <span
                className={cn(
                  'flex h-8 w-8 shrink-0 items-center justify-center rounded-md',
                  isSelected
                    ? 'bg-[color:var(--accent)] text-[color:var(--accent-on)]'
                    : 'bg-[color:var(--surface-2)] text-[color:var(--text-3)] group-hover:text-[color:var(--text-2)]',
                )}
              >
                <Icon className="h-4 w-4" aria-hidden />
              </span>
              <span
                className={cn(
                  'min-w-0 text-sm font-medium',
                  isSelected
                    ? 'text-[color:var(--text-1)]'
                    : 'text-[color:var(--text-2)]',
                )}
              >
                {t(opt.labelKey)}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * Step 0 — language picker. A keyboard-operable radio grid of the supported
 * locales, each tile showing the language's native name + flag (autonyms are
 * NOT translated — a Turkish speaker looks for "Türkçe", not "Turkish"). The
 * heading/description come from the `onboarding.language.*` catalog keys.
 * Selecting a tile persists the locale and re-renders the dialog in it.
 */
function LanguageStep({
  title,
  description,
  active,
  pending,
  onSelect,
}: {
  title: string;
  description: string;
  active: Locale;
  pending: boolean;
  onSelect: (locale: Locale) => void;
}): ReactElement {
  return (
    <fieldset disabled={pending} className="disabled:opacity-60">
      <legend className="mb-1 text-sm font-medium text-[color:var(--text-2)]">
        {title}
      </legend>
      <p className="mb-3 text-xs text-[color:var(--text-3)]">{description}</p>
      <div
        role="radiogroup"
        className="grid grid-cols-2 gap-2 sm:grid-cols-3"
        data-testid="welcome-options-language"
      >
        {LOCALES.map((loc) => {
          const meta = LOCALE_LABELS[loc];
          const isSelected = active === loc;
          return (
            <button
              key={loc}
              type="button"
              role="radio"
              aria-checked={isSelected}
              data-testid={`welcome-option-${loc}`}
              onClick={() => onSelect(loc)}
              className={cn(
                'group flex items-center gap-2.5 rounded-lg border p-3 text-left transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
                isSelected
                  ? 'border-[color:var(--accent)] bg-[color:var(--accent-soft)]'
                  : 'border-[color:var(--border-1)] bg-[color:var(--surface-1)] hover:border-[color:var(--border-2)] hover:bg-[color:var(--surface-2)]',
              )}
            >
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center text-xl"
                aria-hidden
              >
                {meta.flag}
              </span>
              <span
                className={cn(
                  'min-w-0 truncate text-sm font-medium',
                  isSelected
                    ? 'text-[color:var(--text-1)]'
                    : 'text-[color:var(--text-2)]',
                )}
              >
                {meta.nativeName}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Final panel — shows what was seeded, then closes via "Get started". */
function SuccessPanel({
  seeded,
  onDone,
}: {
  seeded: SeededSampleSummary;
  onDone: () => void;
}): ReactElement {
  const t = useTranslations('onboarding');
  const rows: ReadonlyArray<{ key: string; count: number }> = [
    { key: 'media', count: seeded.media },
    { key: 'designs', count: seeded.designs },
    { key: 'compositions', count: seeded.compositions },
    { key: 'playlists', count: seeded.playlists },
    { key: 'screens', count: seeded.screens },
    { key: 'videoWalls', count: seeded.videoWalls },
  ];
  return (
    <div data-testid="welcome-success">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[color:var(--tone-success-bg)] text-[color:var(--tone-success-fg)]">
            <Check className="h-4 w-4" aria-hidden />
          </span>
          {t('success.title')}
        </DialogTitle>
        <DialogDescription>{t('success.subtitle')}</DialogDescription>
      </DialogHeader>

      <dl className="mt-4 grid grid-cols-2 gap-2">
        {rows.map((row) => (
          <div
            key={row.key}
            className="rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-3"
          >
            <dt className="text-xs font-medium uppercase tracking-wide text-[color:var(--text-3)]">
              {t(`success.kinds.${row.key}`)}
            </dt>
            <dd className="mt-1 font-display text-xl font-bold tabular-nums text-[color:var(--text-1)]">
              {row.count}
            </dd>
          </div>
        ))}
      </dl>

      <p className="mt-4 text-sm text-[color:var(--text-2)]">
        {t('success.hint')}
      </p>

      <div className="mt-4 flex justify-end">
        <Button
          variant="primary"
          size="sm"
          onClick={onDone}
          data-testid="welcome-success-done"
        >
          {t('success.cta')}
        </Button>
      </div>
    </div>
  );
}
