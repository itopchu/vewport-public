'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftFromLine,
  ArrowRightFromLine,
  MousePointer2,
  Play,
  Plus,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  ANIMATION_PRESETS,
  AnimationCategory,
  defaultSpecFor,
  getPresetsForCategory,
  type AnimationEasing,
  type AnimationPresetId,
  type AnimationSpec,
  type DesignEngine,
  type ElementAnimations,
} from '@vewport/design-engine';
import {
  defaultCustomSpec,
  type CustomAnimationSpec,
  type PresetAnimationSpec,
} from '@vewport/shared-types';
import { playAnimation } from '@vewport/animation-engine';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import { NumberInput } from './NumberInput';
import { SelectInput } from './SelectInput';
import { EasingCurvePreview } from './timeline/EasingCurvePreview';
import { cn } from '@/lib/utils';

type CategoryTabId = 'entrance' | 'emphasis' | 'exit';
type AuthoringMode = 'preset' | 'custom';

interface CategoryTab {
  id: CategoryTabId;
  label: string;
  category: AnimationCategory;
  Icon: typeof Sparkles;
}

const TABS: CategoryTab[] = [
  {
    id: 'entrance',
    label: 'Entrance',
    category: AnimationCategory.ENTRANCE,
    Icon: ArrowRightFromLine,
  },
  {
    id: 'emphasis',
    label: 'Emphasis',
    category: AnimationCategory.EMPHASIS,
    Icon: Sparkles,
  },
  {
    id: 'exit',
    label: 'Exit',
    category: AnimationCategory.EXIT,
    Icon: ArrowLeftFromLine,
  },
];

const EASING_OPTIONS: ReadonlyArray<{ value: AnimationEasing; label: string }> = [
  { value: 'linear', label: 'Linear' },
  { value: 'ease-in', label: 'Ease in' },
  { value: 'ease-out', label: 'Ease out' },
  { value: 'ease-in-out', label: 'Ease in-out' },
];

/**
 * `defaultSpecFor` in `@vewport/design-engine` still returns the
 * legacy (pre-5.5) shape without a `kind` field. Until Track A's
 * catalogue patch lands we inject the discriminator here so the rest of
 * this file can deal strictly in the discriminated union.
 */
function buildPresetSpec(
  presetId: AnimationPresetId,
  category: AnimationCategory,
): PresetAnimationSpec {
  const base = defaultSpecFor(presetId, category);
  return {
    kind: 'preset',
    preset: base.preset,
    category: base.category,
    durationMs: base.durationMs,
    delayMs: base.delayMs,
    easing: base.easing,
    iterationCount: base.iterationCount,
  };
}

function isPreset(spec: AnimationSpec | null | undefined): spec is PresetAnimationSpec {
  return spec != null && spec.kind === 'preset';
}

function isCustom(spec: AnimationSpec | null | undefined): spec is CustomAnimationSpec {
  return spec != null && spec.kind === 'custom';
}

/**
 * Right-panel UI for authoring per-element animations.
 *
 * Session 5.5 — the panel gains a Preset / Custom mode toggle per tab.
 * The custom branch points at the Timeline panel (Session 5.5 Track B)
 * that lives at the bottom of the Designer shell; the preset branch
 * keeps the Session 5.0 grid + spec controls.
 */
export function AnimationPanel(): JSX.Element {
  const engine = useDesignEngine();
  const selectedIds = useDesignerStore((s) => s.selectedIds);
  // Re-read when the engine emits animations:changed. We bump a local
  // counter on the event; TanStack Query / Zustand aren't set up for
  // this particular data source.
  const [animTick, setAnimTick] = useState(0);

  useEffect(() => {
    if (!engine) return;
    const handler = (): void => setAnimTick((x) => x + 1);
    engine.on('animations:changed', handler);
    return () => engine.off('animations:changed', handler);
  }, [engine]);

  if (!engine) {
    return (
      <EmptyShell
        Icon={MousePointer2}
        title="Loading"
        description="Waiting for the designer engine to boot…"
      />
    );
  }
  if (selectedIds.length === 0) {
    return (
      <EmptyShell
        Icon={MousePointer2}
        title="No element selected"
        description="Select an element on the canvas to attach an animation."
      />
    );
  }
  if (selectedIds.length > 1) {
    return (
      <StaggerEditor engine={engine} elementIds={selectedIds} animTick={animTick} />
    );
  }

  const elementId = selectedIds[0]!;
  return <AnimationEditor engine={engine} elementId={elementId} animTick={animTick} />;
}

interface AnimationEditorProps {
  engine: DesignEngine;
  elementId: string;
  animTick: number;
}

function AnimationEditor({ engine, elementId, animTick }: AnimationEditorProps): JSX.Element {
  const [tabId, setTabId] = useState<CategoryTabId>('entrance');
  const tab = TABS.find((t) => t.id === tabId) ?? TABS[0]!;

  // `animTick` is read here so the compiler knows it's used — the state
  // bump above is what drives re-renders; the actual `engine` getters
  // are plain functions.
  const animations: ElementAnimations = useMemo(
    () => engine.getElementAnimations(elementId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [engine, elementId, animTick],
  );

  const presets = useMemo(() => getPresetsForCategory(tab.category), [tab]);

  return (
    <div className="flex h-full flex-col">
      <div role="tablist" className="flex border-b border-[color:var(--border-1)] bg-[color:var(--surface-1)]">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tabId === t.id}
            data-testid={`animation-tab-${t.id}`}
            onClick={() => setTabId(t.id)}
            className={cn(
              'flex flex-1 items-center justify-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium uppercase tracking-wide transition-colors',
              tabId === t.id
                ? 'border-[color:var(--accent)] text-[color:var(--text-1)]'
                : 'border-transparent text-[color:var(--text-3)] hover:text-[color:var(--text-2)]',
            )}
          >
            <t.Icon className="h-3.5 w-3.5" />
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto">
        {tab.category === AnimationCategory.EMPHASIS ? (
          <EmphasisTab
            engine={engine}
            elementId={elementId}
            tabId={tab.id}
            animations={animations}
            presets={presets.map((p) => p.id)}
          />
        ) : (
          <SingleSlotTab
            engine={engine}
            elementId={elementId}
            category={tab.category}
            tabId={tab.id}
            animations={animations}
          />
        )}
      </div>
    </div>
  );
}

// ======================================================================
// Stagger — multi-element cascade (sequence reveal)
// ======================================================================

interface StaggerEditorProps {
  engine: DesignEngine;
  elementIds: readonly string[];
  animTick: number;
}

/**
 * Shown when 2+ elements are selected. Cascades ONE entrance/exit preset
 * across the whole selection with an incremental per-element delay, so the
 * group reveals/leaves one after another — the premium "sequence" motion.
 * Emphasis is omitted (it loops; a stagger has no meaning there). The full
 * Preview plays the cascade exactly as a screen will.
 */
function StaggerEditor({
  engine,
  elementIds,
  animTick,
}: StaggerEditorProps): JSX.Element {
  const [category, setCategory] = useState<
    AnimationCategory.ENTRANCE | AnimationCategory.EXIT
  >(AnimationCategory.ENTRANCE);
  const [stepMs, setStepMs] = useState(120);
  const [reverse, setReverse] = useState(false);

  // What's currently applied to the FIRST element in the chosen category —
  // drives the grid highlight and the Clear affordance. Re-reads on
  // animations:changed via animTick.
  const applied = useMemo(() => {
    const first = elementIds[0];
    if (!first) return null;
    const a = engine.getElementAnimations(first);
    const spec = category === AnimationCategory.ENTRANCE ? a.entrance : a.exit;
    return spec && spec.kind === 'preset' ? spec.preset : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, elementIds, category, animTick]);

  const apply = useCallback(
    (presetId: AnimationPresetId) => {
      const ordered = reverse ? [...elementIds].reverse() : [...elementIds];
      engine.setStaggeredAnimation(
        ordered,
        category,
        buildPresetSpec(presetId, category),
        stepMs,
      );
    },
    [engine, elementIds, category, stepMs, reverse],
  );

  const clearAll = useCallback(() => {
    for (const id of elementIds) {
      engine.setElementAnimation(id, category, null);
    }
  }, [engine, elementIds, category]);

  return (
    <div className="flex flex-col gap-3 p-3">
      <div>
        <div className="flex items-center gap-1.5 text-sm font-medium text-[color:var(--text-1)]">
          <Sparkles className="h-4 w-4 text-[color:var(--accent)]" />
          Stagger {elementIds.length} elements
        </div>
        <p className="mt-1 text-2xs text-[color:var(--text-3)]">
          Pick a preset to cascade it across the selection — each element starts{' '}
          {stepMs}ms after the previous, in selection order
          {reverse ? ' (reversed)' : ''}. Use Preview to watch the sequence.
        </p>
      </div>

      <div
        role="tablist"
        aria-label="Stagger category"
        className="inline-flex self-start rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] p-0.5"
      >
        {[
          { c: AnimationCategory.ENTRANCE as const, label: 'Entrance' },
          { c: AnimationCategory.EXIT as const, label: 'Exit' },
        ].map(({ c, label }) => (
          <button
            key={label}
            type="button"
            role="tab"
            aria-selected={category === c}
            data-testid={`stagger-cat-${label.toLowerCase()}`}
            onClick={() => setCategory(c)}
            className={cn(
              'rounded px-3 py-1 text-2xs font-medium uppercase tracking-wide transition-colors',
              category === c
                ? 'bg-[color:var(--accent)] text-[color:var(--text-on-brand)]'
                : 'text-[color:var(--text-2)] hover:text-[color:var(--text-1)]',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <PresetGrid category={category} selected={applied} onPick={apply} />

      <div className="flex items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-2xs font-medium uppercase tracking-wide text-[color:var(--text-2)]">
          Step
          <span className="inline-flex items-center gap-1">
            <input
              type="number"
              min={0}
              max={5000}
              step={20}
              value={stepMs}
              onChange={(e) =>
                setStepMs(
                  Math.max(0, Math.min(5000, Math.trunc(Number(e.target.value)) || 0)),
                )
              }
              data-testid="stagger-step"
              className="h-7 w-16 rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] px-2 text-xs text-[color:var(--text-1)]"
            />
            <span className="text-[color:var(--text-3)]">ms</span>
          </span>
        </label>
        <label className="flex items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-[color:var(--text-2)]">
          <input
            type="checkbox"
            checked={reverse}
            onChange={(e) => setReverse(e.target.checked)}
            data-testid="stagger-reverse"
            className="h-3.5 w-3.5 rounded border-[color:var(--border-1)] bg-[color:var(--surface-2)] accent-[color:var(--accent)]"
          />
          Reverse
        </label>
      </div>

      {applied && (
        <button
          type="button"
          onClick={clearAll}
          data-testid="stagger-clear"
          className="inline-flex items-center justify-center gap-1.5 self-start rounded-md border border-[color:var(--border-1)] px-3 py-1.5 text-xs font-medium text-[color:var(--text-2)] transition-colors hover:border-[color:var(--border-2)] hover:text-[color:var(--text-1)]"
        >
          <Trash2 className="h-3 w-3" />
          Clear from selection
        </button>
      )}
    </div>
  );
}

// ======================================================================
// Mode toggle (Preset / Custom) — shared by all three tabs
// ======================================================================

interface ModeToggleProps {
  tabId: CategoryTabId;
  mode: AuthoringMode;
  onPreset: () => void;
  onCustom: () => void;
}

function ModeToggle({ tabId, mode, onPreset, onCustom }: ModeToggleProps): JSX.Element {
  return (
    <div
      role="tablist"
      className="inline-flex items-center gap-1 self-start rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] p-0.5"
    >
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'preset'}
        data-testid={`anim-mode-toggle-preset-${tabId}`}
        onClick={onPreset}
        className={cn(
          'rounded px-3 py-1 text-2xs font-medium uppercase tracking-wide transition-colors',
          mode === 'preset'
            ? 'bg-[color:var(--accent)] text-[color:var(--text-on-brand)]'
            : 'text-[color:var(--text-2)] hover:text-[color:var(--text-1)]',
        )}
      >
        Preset
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'custom'}
        data-testid={`anim-mode-toggle-custom-${tabId}`}
        onClick={onCustom}
        className={cn(
          'rounded px-3 py-1 text-2xs font-medium uppercase tracking-wide transition-colors',
          mode === 'custom'
            ? 'bg-[color:var(--accent)] text-[color:var(--text-on-brand)]'
            : 'text-[color:var(--text-2)] hover:text-[color:var(--text-1)]',
        )}
      >
        Custom
      </button>
    </div>
  );
}

// ======================================================================
// Custom-mode summary + "edit in timeline" CTA
// ======================================================================

interface CustomSummaryProps {
  tabId: CategoryTabId;
  spec: CustomAnimationSpec;
  onOpenTimeline: () => void;
  onChangeMeta: (patch: Partial<AnimationSpec>) => void;
  onRemove: () => void;
  showIterations: boolean;
  engine: DesignEngine;
  elementId: string;
}

function CustomSummary({
  tabId,
  spec,
  onOpenTimeline,
  onChangeMeta,
  onRemove,
  showIterations,
  engine,
  elementId,
}: CustomSummaryProps): JSX.Element {
  const count = spec.keyframes.length;
  const durationSec = (spec.durationMs / 1000).toFixed(2);
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-sm font-medium text-[color:var(--text-1)]">
            {count} keyframe{count === 1 ? '' : 's'} · {durationSec}s
          </div>
          <p className="mt-1 text-2xs text-[color:var(--text-3)]">
            Custom timeline overrides the preset grid. Edit lane values
            frame-by-frame in the Timeline panel.
          </p>
        </div>
        <Sliders className="h-4 w-4 mt-0.5 text-[color:var(--accent)]" />
      </div>
      <button
        type="button"
        onClick={onOpenTimeline}
        className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[color:var(--accent)] px-3 py-1.5 text-xs font-medium text-[color:var(--text-on-brand)] transition-colors hover:bg-[color:var(--accent-strong)]"
        data-testid={`anim-open-timeline-${tabId}`}
      >
        <Sliders className="h-3 w-3" />
        Edit in Timeline
      </button>
      <SpecControls
        engine={engine}
        elementId={elementId}
        spec={spec}
        onChange={onChangeMeta}
        onRemove={onRemove}
        showIterations={showIterations}
      />
    </div>
  );
}

// ======================================================================
// Entrance / Exit — single-slot editor
// ======================================================================

interface SingleSlotTabProps {
  engine: DesignEngine;
  elementId: string;
  category: AnimationCategory;
  tabId: CategoryTabId;
  animations: ElementAnimations;
}

function SingleSlotTab({
  engine,
  elementId,
  category,
  tabId,
  animations,
}: SingleSlotTabProps): JSX.Element {
  const openTimeline = useDesignerStore((s) => s.openTimeline);
  const current: AnimationSpec | null =
    category === AnimationCategory.ENTRANCE
      ? animations.entrance ?? null
      : animations.exit ?? null;

  const mode: AuthoringMode = isCustom(current) ? 'custom' : 'preset';

  const pickPreset = useCallback(
    (presetId: AnimationPresetId) => {
      const spec = buildPresetSpec(presetId, category);
      engine.setElementAnimation(elementId, category, spec);
    },
    [engine, elementId, category],
  );

  const updateMeta = useCallback(
    (patch: Partial<AnimationSpec>) => {
      if (!current) return;
      if (current.kind === 'preset') {
        const next: PresetAnimationSpec = {
          ...current,
          ...patch,
          kind: 'preset',
          preset: current.preset,
          category,
        };
        engine.setElementAnimation(elementId, category, next);
      } else {
        const next: CustomAnimationSpec = {
          ...current,
          ...patch,
          kind: 'custom',
          name: current.name,
          keyframes: current.keyframes,
          category,
        };
        engine.setElementAnimation(elementId, category, next);
      }
    },
    [engine, elementId, category, current],
  );

  const clear = useCallback(() => {
    engine.setElementAnimation(elementId, category, null);
  }, [engine, elementId, category]);

  const switchToCustom = useCallback(() => {
    const fresh = defaultCustomSpec(category);
    if (isPreset(current)) {
      fresh.durationMs = current.durationMs;
      fresh.delayMs = current.delayMs;
      fresh.easing = current.easing;
      fresh.iterationCount = current.iterationCount;
    }
    engine.setElementAnimation(elementId, category, fresh);
  }, [engine, elementId, category, current]);

  const switchToPreset = useCallback(() => {
    if (isCustom(current) && current.keyframes.length > 0) {
      const confirmed =
        typeof window !== 'undefined'
          ? window.confirm('Discard custom keyframes?')
          : true;
      if (!confirmed) return;
    }
    const firstPreset = getPresetsForCategory(category)[0];
    if (!firstPreset) {
      engine.setElementAnimation(elementId, category, null);
      return;
    }
    engine.setElementAnimation(
      elementId,
      category,
      buildPresetSpec(firstPreset.id, category),
    );
  }, [engine, elementId, category, current]);

  const handleOpenTimeline = useCallback(() => {
    openTimeline({ elementId, category });
  }, [openTimeline, elementId, category]);

  return (
    <div className="flex flex-col gap-3 p-3">
      <ModeToggle
        tabId={tabId}
        mode={mode}
        onPreset={switchToPreset}
        onCustom={switchToCustom}
      />
      {mode === 'preset' ? (
        <>
          <PresetGrid
            category={category}
            selected={isPreset(current) ? current.preset : null}
            onPick={pickPreset}
          />
          {isPreset(current) && (
            <SpecControls
              engine={engine}
              elementId={elementId}
              spec={current}
              onChange={updateMeta}
              onRemove={clear}
              showIterations={false}
            />
          )}
        </>
      ) : (
        isCustom(current) && (
          <CustomSummary
            tabId={tabId}
            spec={current}
            onOpenTimeline={handleOpenTimeline}
            onChangeMeta={updateMeta}
            onRemove={clear}
            showIterations={false}
            engine={engine}
            elementId={elementId}
          />
        )
      )}
    </div>
  );
}

// ======================================================================
// Emphasis — stacked array editor
// ======================================================================

interface EmphasisTabProps {
  engine: DesignEngine;
  elementId: string;
  tabId: CategoryTabId;
  animations: ElementAnimations;
  presets: AnimationPresetId[];
}

function EmphasisTab({
  engine,
  elementId,
  tabId,
  animations,
  presets,
}: EmphasisTabProps): JSX.Element {
  const openTimeline = useDesignerStore((s) => s.openTimeline);
  // Memoize so the `list` reference stays stable while the underlying
  // emphasis array does — keeps the useCallbacks below from re-creating
  // on every render of this tab.
  const list = useMemo(() => animations.emphasis ?? [], [animations.emphasis]);

  // Mode is derived from the first emphasis spec (the "active" one we
  // apply the custom timeline to). If empty, default to preset.
  const active = list[0] ?? null;
  const mode: AuthoringMode = isCustom(active) ? 'custom' : 'preset';

  const addPreset = useCallback(
    (presetId: AnimationPresetId) => {
      engine.setElementAnimation(
        elementId,
        AnimationCategory.EMPHASIS,
        buildPresetSpec(presetId, AnimationCategory.EMPHASIS),
      );
    },
    [engine, elementId],
  );

  const updateAt = useCallback(
    (index: number, patch: Partial<AnimationSpec>) => {
      const current = list[index];
      if (!current) return;
      let next: AnimationSpec;
      if (current.kind === 'preset') {
        next = {
          ...current,
          ...patch,
          kind: 'preset',
          preset: current.preset,
          category: AnimationCategory.EMPHASIS,
        };
      } else {
        next = {
          ...current,
          ...patch,
          kind: 'custom',
          name: current.name,
          keyframes: current.keyframes,
          category: AnimationCategory.EMPHASIS,
        };
      }
      const updated = list.map((spec, i) => (i === index ? next : spec));
      engine.setElementEmphasis(elementId, updated);
    },
    [engine, elementId, list],
  );

  const removeAt = useCallback(
    (index: number) => {
      engine.removeElementEmphasis(elementId, index);
    },
    [engine, elementId],
  );

  const switchToCustom = useCallback(() => {
    const fresh = defaultCustomSpec(AnimationCategory.EMPHASIS);
    if (isPreset(active)) {
      fresh.durationMs = active.durationMs;
      fresh.delayMs = active.delayMs;
      fresh.easing = active.easing;
      fresh.iterationCount = active.iterationCount;
    }
    engine.setElementEmphasis(elementId, [fresh]);
  }, [engine, elementId, active]);

  const switchToPreset = useCallback(() => {
    if (isCustom(active) && active.keyframes.length > 0) {
      const confirmed =
        typeof window !== 'undefined'
          ? window.confirm('Discard custom keyframes?')
          : true;
      if (!confirmed) return;
    }
    const firstPreset = getPresetsForCategory(AnimationCategory.EMPHASIS)[0];
    if (!firstPreset) {
      engine.setElementEmphasis(elementId, []);
      return;
    }
    engine.setElementEmphasis(elementId, [
      buildPresetSpec(firstPreset.id, AnimationCategory.EMPHASIS),
    ]);
  }, [engine, elementId, active]);

  const handleOpenTimeline = useCallback(() => {
    openTimeline({ elementId, category: AnimationCategory.EMPHASIS });
  }, [openTimeline, elementId]);

  return (
    <div className="flex flex-col gap-3 p-3">
      <ModeToggle
        tabId={tabId}
        mode={mode}
        onPreset={switchToPreset}
        onCustom={switchToCustom}
      />
      {mode === 'custom' && isCustom(active) ? (
        <CustomSummary
          tabId={tabId}
          spec={active}
          onOpenTimeline={handleOpenTimeline}
          onChangeMeta={(patch) => updateAt(0, patch)}
          onRemove={() => removeAt(0)}
          showIterations
          engine={engine}
          elementId={elementId}
        />
      ) : (
        <>
          <div className="rounded-md bg-[color:var(--surface-2)] p-2 text-2xs text-[color:var(--text-3)]">
            Emphasis presets are stored with your design and loop during
            live playback. Use the Preview button to see each preset on the
            canvas now.
          </div>
          <PresetGrid
            category={AnimationCategory.EMPHASIS}
            selected={null}
            onPick={addPreset}
            allowedPresets={presets}
            actionLabel="Add"
          />
          <div className="flex flex-col gap-2">
            {list.map((spec, i) => {
              if (spec.kind !== 'preset') return null;
              return (
                <div
                  key={`${spec.preset}-${i}`}
                  className="rounded-xl border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-3"
                >
                  <div className="mb-2 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-medium text-[color:var(--text-1)]">
                      <Sparkles className="h-3.5 w-3.5 text-[color:var(--accent)]" />
                      <span>{prettyName(spec.preset)}</span>
                      <span className="rounded-full bg-[color:var(--surface-2)] px-2 py-0.5 text-3xs uppercase text-[color:var(--text-3)]">
                        #{i + 1}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeAt(i)}
                      className="rounded p-1 text-[color:var(--text-3)] hover:bg-[color:var(--surface-2)] hover:text-[color:var(--error-300)]"
                      aria-label="Remove emphasis preset"
                      data-testid={`emphasis-remove-${i}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <SpecControls
                    engine={engine}
                    elementId={elementId}
                    spec={spec}
                    onChange={(p) => updateAt(i, p)}
                    onRemove={() => removeAt(i)}
                    showIterations
                  />
                </div>
              );
            })}
            {list.length === 0 && (
              <div className="rounded-md border border-dashed border-[color:var(--border-1)] px-3 py-6 text-center text-xs text-[color:var(--text-3)]">
                Pick a preset above to add an emphasis beat.
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ======================================================================
// Preset grid (reused by all three tabs)
// ======================================================================

interface PresetGridProps {
  category: AnimationCategory;
  selected: AnimationPresetId | null;
  onPick: (id: AnimationPresetId) => void;
  allowedPresets?: AnimationPresetId[];
  actionLabel?: string;
}

function PresetGrid({
  category,
  selected,
  onPick,
  allowedPresets,
  actionLabel,
}: PresetGridProps): JSX.Element {
  const allowed = useMemo(() => {
    if (allowedPresets) return new Set<AnimationPresetId>(allowedPresets);
    return null;
  }, [allowedPresets]);

  const presets = useMemo(
    () =>
      ANIMATION_PRESETS.filter(
        (p) => p.category === category && (!allowed || allowed.has(p.id)),
      ),
    [category, allowed],
  );

  return (
    <div className="grid grid-cols-2 gap-2" data-testid="animation-preset-grid">
      {presets.map((p) => {
        const isSelected = selected === p.id;
        return (
          <button
            key={p.id}
            type="button"
            data-testid={`animation-preset-${p.id}`}
            data-selected={isSelected ? 'true' : 'false'}
            onClick={() => onPick(p.id)}
            className={cn(
              'group flex flex-col items-center gap-2 rounded-xl border p-3 text-left transition-colors',
              isSelected
                ? 'border-[color:var(--accent)] bg-[color:var(--accent-soft)]'
                : 'border-[color:var(--border-1)] bg-[color:var(--surface-1)] hover:border-[color:var(--border-2)]',
            )}
          >
            <PresetPreviewSwatch presetId={p.id} />
            <div className="flex w-full flex-col">
              <span className="text-xs font-medium text-[color:var(--text-1)]">
                {p.name}
              </span>
              {actionLabel && (
                <span className="flex items-center gap-1 text-3xs uppercase tracking-wide text-[color:var(--accent)] opacity-0 transition-opacity group-hover:opacity-100">
                  <Plus className="h-2.5 w-2.5" />
                  {actionLabel}
                </span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 64×64 swatch that previews the preset with a pure-CSS keyframe loop.
 * Avoids WAAPI here because CSS keyframes auto-loop without JS bookkeeping
 * and the panel has up to 6 of these running concurrently.
 */
function PresetPreviewSwatch({ presetId }: { presetId: AnimationPresetId }): JSX.Element {
  const animationName = swatchAnimationName(presetId);
  return (
    <div
      className="relative flex h-16 w-16 items-center justify-center overflow-hidden rounded-md bg-[color:var(--surface-2)]"
      aria-hidden="true"
    >
      <span
        className="inline-block h-6 w-6 rounded bg-[color:var(--accent)]"
        style={{
          animation: `${animationName} 1.6s ease-in-out infinite`,
        }}
      />
      <style>{SWATCH_KEYFRAMES_CSS}</style>
    </div>
  );
}

// ======================================================================
// Shared spec controls (duration / delay / easing / preview / remove)
// ======================================================================

interface SpecControlsProps {
  engine: DesignEngine;
  elementId: string;
  spec: AnimationSpec;
  onChange: (patch: Partial<AnimationSpec>) => void;
  onRemove: () => void;
  showIterations: boolean;
}

function SpecControls({
  engine,
  elementId,
  spec,
  onChange,
  onRemove,
  showIterations,
}: SpecControlsProps): JSX.Element {
  const [isPreviewing, setPreviewing] = useState(false);

  const preview = useCallback(async () => {
    if (isPreviewing) return;
    const target = findCanvasElement(engine, elementId);
    if (!target) {
      console.warn('[designer] preview: element not found in canvas DOM');
      return;
    }
    setPreviewing(true);
    try {
      await playAnimation(target, spec);
    } finally {
      setPreviewing(false);
    }
  }, [isPreviewing, engine, elementId, spec]);

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-3">
      <Row label="Duration">
        <NumberInput
          value={spec.durationMs}
          onCommit={(v) => onChange({ durationMs: v })}
          min={100}
          max={3000}
          step={50}
          suffix="ms"
          data-testid="anim-duration"
        />
      </Row>
      <Row label="Delay">
        <NumberInput
          value={spec.delayMs}
          onCommit={(v) => onChange({ delayMs: v })}
          min={0}
          max={10000}
          step={100}
          suffix="ms"
          data-testid="anim-delay"
        />
      </Row>
      <Row label="Easing">
        <div className="flex w-full items-center gap-2">
          <SelectInput<AnimationEasing>
            value={spec.easing}
            options={EASING_OPTIONS}
            onCommit={(v) => onChange({ easing: v })}
            data-testid="anim-easing"
          />
          <EasingCurvePreview
            easing={spec.easing}
            className="shrink-0 text-[color:var(--text-2)]"
          />
        </div>
      </Row>
      {showIterations && (
        <Row label="Loop">
          <SelectInput<string>
            value={
              spec.iterationCount === 'infinite'
                ? 'infinite'
                : String(spec.iterationCount ?? 1)
            }
            options={[
              { label: 'Once', value: '1' },
              { label: '2×', value: '2' },
              { label: '3×', value: '3' },
              { label: '5×', value: '5' },
              { label: 'Infinite', value: 'infinite' },
            ]}
            onCommit={(v) =>
              onChange({
                iterationCount: v === 'infinite' ? 'infinite' : Number(v),
              })
            }
            data-testid="animation-loop-select"
          />
        </Row>
      )}
      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          onClick={preview}
          disabled={isPreviewing}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[color:var(--accent)] px-3 py-1.5 text-xs font-medium text-[color:var(--text-on-brand)] transition-colors hover:bg-[color:var(--accent-strong)] disabled:cursor-wait disabled:opacity-60"
          data-testid="anim-preview"
        >
          <Play className="h-3 w-3" />
          {isPreviewing ? 'Playing…' : 'Preview on canvas'}
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="inline-flex items-center gap-1 rounded-md border border-[color:var(--border-1)] px-3 py-1.5 text-xs text-[color:var(--text-2)] transition-colors hover:border-[color:var(--border-2)] hover:text-[color:var(--text-1)]"
          data-testid="anim-remove"
        >
          <X className="h-3 w-3" />
          Remove
        </button>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-[color:var(--text-2)]">
      <span>{label}</span>
      <div>{children}</div>
    </label>
  );
}

// ======================================================================
// Empty state + helpers
// ======================================================================

interface EmptyShellProps {
  Icon: typeof Sparkles;
  title: string;
  description: string;
}

function EmptyShell({ Icon, title, description }: EmptyShellProps): JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <Icon className="h-9 w-9 text-[color:var(--text-3)]" />
      <div>
        <div className="text-sm font-medium text-[color:var(--text-1)]">{title}</div>
        <p className="mt-1 text-xs text-[color:var(--text-3)]">{description}</p>
      </div>
    </div>
  );
}

function prettyName(presetId: AnimationPresetId): string {
  const meta = ANIMATION_PRESETS.find((p) => p.id === presetId);
  return meta ? meta.name : presetId;
}

/**
 * Locate the DOM element the designer canvas renders for `elementId`.
 * The Fabric canvas doesn't use DOM nodes per element, so we fall back
 * to the root canvas node when we can't find a per-element preview.
 * Returning null causes the preview button to no-op with a warning.
 */
function findCanvasElement(engine: DesignEngine, elementId: string): Element | null {
  // Prefer any DOM renderer output (future integration — renderer writes
  // [data-element-id] nodes). Fall back to the Fabric lower-canvas so
  // the user at least sees a whole-canvas animation for the preview.
  const byId = document.querySelector(`[data-element-id="${cssEscape(elementId)}"]`);
  if (byId) return byId;
  const canvas = engine.getCanvas();
  const upperCanvasEl = (canvas as unknown as { upperCanvasEl?: HTMLCanvasElement })
    .upperCanvasEl;
  if (upperCanvasEl) return upperCanvasEl;
  const lowerCanvasEl = (canvas as unknown as { lowerCanvasEl?: HTMLCanvasElement })
    .lowerCanvasEl;
  return lowerCanvasEl ?? null;
}

function cssEscape(raw: string): string {
  const cssGlobal = (globalThis as unknown as {
    CSS?: { escape?: (s: string) => string };
  }).CSS;
  if (cssGlobal && typeof cssGlobal.escape === 'function') {
    return cssGlobal.escape(raw);
  }
  return raw.replace(/([^a-zA-Z0-9_-])/g, (m) => `\\${m}`);
}

// ======================================================================
// Preset swatch keyframes (inline so no global CSS edits required)
// ======================================================================

function swatchAnimationName(presetId: AnimationPresetId): string {
  return `sc-swatch-${presetId}`;
}

const SWATCH_KEYFRAMES_CSS = `
@keyframes sc-swatch-fade-in { 0%,20%{opacity:0} 60%,100%{opacity:1} }
@keyframes sc-swatch-fade-out { 0%,20%{opacity:1} 60%,100%{opacity:0} }
@keyframes sc-swatch-slide-in-left { 0%,20%{transform:translateX(-100%);opacity:0} 60%,100%{transform:translateX(0);opacity:1} }
@keyframes sc-swatch-slide-in-right { 0%,20%{transform:translateX(100%);opacity:0} 60%,100%{transform:translateX(0);opacity:1} }
@keyframes sc-swatch-slide-in-up { 0%,20%{transform:translateY(100%);opacity:0} 60%,100%{transform:translateY(0);opacity:1} }
@keyframes sc-swatch-slide-in-down { 0%,20%{transform:translateY(-100%);opacity:0} 60%,100%{transform:translateY(0);opacity:1} }
@keyframes sc-swatch-zoom-in { 0%,20%{transform:scale(0.5);opacity:0} 60%,100%{transform:scale(1);opacity:1} }
@keyframes sc-swatch-slide-out-left { 0%,20%{transform:translateX(0);opacity:1} 60%,100%{transform:translateX(-100%);opacity:0} }
@keyframes sc-swatch-slide-out-right { 0%,20%{transform:translateX(0);opacity:1} 60%,100%{transform:translateX(100%);opacity:0} }
@keyframes sc-swatch-slide-out-up { 0%,20%{transform:translateY(0);opacity:1} 60%,100%{transform:translateY(-100%);opacity:0} }
@keyframes sc-swatch-slide-out-down { 0%,20%{transform:translateY(0);opacity:1} 60%,100%{transform:translateY(100%);opacity:0} }
@keyframes sc-swatch-zoom-out { 0%,20%{transform:scale(1);opacity:1} 60%,100%{transform:scale(1.5);opacity:0} }
@keyframes sc-swatch-pulse { 0%,100%{transform:scale(1)} 50%{transform:scale(1.2)} }
@keyframes sc-swatch-shake { 0%,100%{transform:translateX(0)} 20%{transform:translateX(-4px)} 40%{transform:translateX(4px)} 60%{transform:translateX(-4px)} 80%{transform:translateX(4px)} }
@keyframes sc-swatch-bounce { 0%,100%{transform:translateY(0)} 40%{transform:translateY(-10px)} 70%{transform:translateY(-4px)} }
@keyframes sc-swatch-flash { 0%,100%{opacity:1} 25%,75%{opacity:0.3} }
`;
