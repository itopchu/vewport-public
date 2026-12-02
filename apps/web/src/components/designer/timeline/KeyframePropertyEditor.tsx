'use client';

import { useCallback, useMemo, type ChangeEvent } from 'react';
import { Trash2, X } from 'lucide-react';
import {
  AnimationCategory,
  type AnimationEasing,
  type CustomAnimationSpec,
  type CustomKeyframe,
} from '@vewport/shared-types';
import type { ElementAnimations } from '@vewport/design-engine';
import { NumberInput } from '../NumberInput';
import { ColorInput } from '../ColorInput';
import type { KeyframeRef } from '@/stores/designerStore';
import {
  LANE_META,
  LANE_KEYS,
  extractLaneValue,
  readCustomSpecForCategory,
  setLaneValue,
  type LaneKey,
  type LaneValue,
  type ShadowValue,
} from './utils';

/**
 * Floating popover that edits a single keyframe's time (in ms), its
 * value for the currently-selected lane, and its optional per-keyframe
 * easing override. Delete removes the keyframe; close clears the
 * selection in the parent store.
 *
 * Session 6.4 Track A replaced the single NumberInput value path with a
 * `kind`-driven dispatch: number lanes render `NumberInput`, the color
 * lane renders `ColorInput`, and the shadow lane renders a triplet of
 * inputs (Y offset, blur, color).
 *
 * Session 6.5 Track B — added `elementId` so the editor identifies
 * which element's keyframe it's editing. The parent (`TimelinePanel`)
 * is responsible for resolving `spec` from the selected element's
 * animations and routing `onEdit` / `onDelete` writes back to the
 * matching element. The id is exposed on the popover via a
 * `data-element-id` attribute for testing + debugging.
 */
interface KeyframePropertyEditorProps {
  elementId: string;
  spec: CustomAnimationSpec;
  laneKey: LaneKey;
  index: number;
  onEdit: (newKeyframe: CustomKeyframe) => void;
  onDelete: () => void;
  onClose: () => void;
}

const EASING_OPTIONS: ReadonlyArray<{ value: AnimationEasing; label: string }> = [
  { value: 'linear', label: 'Linear' },
  { value: 'ease-in', label: 'Ease in' },
  { value: 'ease-out', label: 'Ease out' },
  { value: 'ease-in-out', label: 'Ease in + out' },
];

function isAnimationEasing(value: string): value is AnimationEasing {
  return (
    value === 'linear' ||
    value === 'ease-in' ||
    value === 'ease-out' ||
    value === 'ease-in-out'
  );
}

export function KeyframePropertyEditor({
  elementId,
  spec,
  laneKey,
  index,
  onEdit,
  onDelete,
  onClose,
}: KeyframePropertyEditorProps): JSX.Element | null {
  const keyframe = spec.keyframes[index];

  const meta = LANE_META[laneKey];

  const handleTimeChange = useCallback(
    (nextMs: number) => {
      if (!keyframe) return;
      const nextTime =
        spec.durationMs > 0 ? nextMs / spec.durationMs : 0;
      const clamped = Math.max(0, Math.min(1, nextTime));
      const next: CustomKeyframe = {
        time: clamped,
        properties: { ...keyframe.properties },
      };
      if (keyframe.easing !== undefined) next.easing = keyframe.easing;
      onEdit(next);
    },
    [keyframe, onEdit, spec.durationMs],
  );

  const handleNumberValueChange = useCallback(
    (nextValue: number) => {
      if (!keyframe) return;
      onEdit(setLaneValue(keyframe, laneKey, nextValue));
    },
    [keyframe, laneKey, onEdit],
  );

  const handleColorValueChange = useCallback(
    (nextValue: string) => {
      if (!keyframe) return;
      onEdit(setLaneValue(keyframe, laneKey, nextValue));
    },
    [keyframe, laneKey, onEdit],
  );

  const handleShadowPatch = useCallback(
    (patch: Partial<ShadowValue>) => {
      if (!keyframe) return;
      const current = extractLaneValue(keyframe, laneKey) as ShadowValue;
      const next: ShadowValue = { ...current, ...patch };
      onEdit(setLaneValue(keyframe, laneKey, next));
    },
    [keyframe, laneKey, onEdit],
  );

  const handleEasingChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      if (!keyframe) return;
      const raw = e.target.value;
      const next: CustomKeyframe = {
        time: keyframe.time,
        properties: { ...keyframe.properties },
      };
      if (raw !== '' && isAnimationEasing(raw)) {
        next.easing = raw;
      }
      // If raw === '' we leave easing undefined to inherit from the spec.
      onEdit(next);
    },
    [keyframe, onEdit],
  );

  if (!keyframe) return null;

  const timeMs = Math.round(keyframe.time * spec.durationMs);

  return (
    <div
      data-testid="kf-editor"
      data-element-id={elementId}
      className="absolute right-3 top-3 z-10 flex w-64 flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-3 shadow-lg"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-medium text-text-primary">
          <span className="rounded-full bg-bg-tertiary px-2 py-0.5 text-3xs uppercase tracking-wide text-text-tertiary">
            {meta.label}
          </span>
          <span className="text-text-tertiary">#{index + 1}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close keyframe editor"
          className="rounded p-1 text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
          data-testid="kf-editor-close"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
        <span>Time</span>
        <NumberInput
          value={timeMs}
          onCommit={handleTimeChange}
          min={0}
          max={spec.durationMs}
          step={10}
          suffix="ms"
          data-testid="kf-editor-time"
        />
      </label>

      {meta.kind === 'number' && (
        <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
          <span>{meta.label}</span>
          <NumberInput
            value={Number(
              (extractLaneValue(keyframe, laneKey) as number).toFixed(3),
            )}
            onCommit={handleNumberValueChange}
            min={meta.min}
            max={meta.max}
            step={meta.step}
            suffix={meta.unit || undefined}
            data-testid="kf-editor-value"
          />
        </label>
      )}

      {meta.kind === 'color' && (
        <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
          <span>{meta.label}</span>
          <div data-testid="kf-editor-value">
            <ColorInput
              value={extractLaneValue(keyframe, laneKey) as string}
              onCommit={handleColorValueChange}
            />
          </div>
        </label>
      )}

      {meta.kind === 'shadow' && (
        <div
          className="flex flex-col gap-2"
          data-testid="kf-editor-value"
        >
          <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
            <span>Offset Y</span>
            <NumberInput
              value={(extractLaneValue(keyframe, laneKey) as ShadowValue).y}
              onCommit={(y) => handleShadowPatch({ y })}
              min={-50}
              max={50}
              step={1}
              suffix="px"
              data-testid="kf-editor-shadow-y"
            />
          </label>
          <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
            <span>Blur</span>
            <NumberInput
              value={(extractLaneValue(keyframe, laneKey) as ShadowValue).blur}
              onCommit={(blur) => handleShadowPatch({ blur })}
              min={0}
              max={50}
              step={1}
              suffix="px"
              data-testid="kf-editor-shadow-blur"
            />
          </label>
          <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
            <span>Color</span>
            <div data-testid="kf-editor-shadow-color">
              <ColorInput
                value={(extractLaneValue(keyframe, laneKey) as ShadowValue).color}
                onCommit={(color) => handleShadowPatch({ color })}
              />
            </div>
          </label>
        </div>
      )}

      <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
        <span>Easing</span>
        <select
          value={keyframe.easing ?? ''}
          onChange={handleEasingChange}
          data-testid="kf-editor-easing"
          className="h-8 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
        >
          <option value="">Inherit from spec</option>
          {EASING_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>

      <button
        type="button"
        onClick={onDelete}
        className="inline-flex items-center justify-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs text-text-secondary transition-colors hover:border-status-error hover:text-status-error"
        data-testid="kf-editor-delete"
      >
        <Trash2 className="h-3 w-3" />
        Delete keyframe
      </button>
    </div>
  );
}

// ======================================================================
// Session 6.7 Track A — Batch keyframe editor (N>1 selection)
// ======================================================================

/**
 * Read-only surface the batch editor uses to look up each ref's current
 * keyframe. Mirrors `DesignEngine.getElementAnimations` so the panel
 * can pass the engine instance directly.
 */
export interface BatchKeyframeReader {
  getElementAnimations(elementId: string): ElementAnimations;
}

interface BatchKeyframePropertyEditorProps {
  activeKeyframes: ReadonlyArray<KeyframeRef>;
  reader: BatchKeyframeReader;
  category: AnimationCategory;
  onBatchSetValue: (lane: LaneKey, value: LaneValue) => void;
  onBatchSetEasing: (easing: AnimationEasing | null) => void;
  onBatchDelete: () => void;
  onClose: () => void;
}

/**
 * Lane-keyed snapshot of every selected keyframe's value on that lane.
 * `null` entries flag refs whose lane is not the row's lane (cross-lane
 * selections); they're dropped from the equality check.
 */
interface LaneSnapshot {
  laneKey: LaneKey;
  values: ReadonlyArray<LaneValue>;
}

function isLaneKey(value: string): value is LaneKey {
  return (LANE_KEYS as readonly string[]).includes(value);
}

function laneValuesEqual(a: LaneValue, b: LaneValue): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  if (
    typeof a === 'object' &&
    a !== null &&
    typeof b === 'object' &&
    b !== null
  ) {
    return a.y === b.y && a.blur === b.blur && a.color === b.color;
  }
  return false;
}

function allValuesEqual(values: ReadonlyArray<LaneValue>): boolean {
  if (values.length <= 1) return true;
  const first = values[0];
  if (first === undefined) return true;
  for (let i = 1; i < values.length; i += 1) {
    const next = values[i];
    if (next === undefined) return false;
    if (!laneValuesEqual(first, next)) return false;
  }
  return true;
}

/**
 * Resolve every ref's lane-local value via the engine reader. Refs
 * whose owning element no longer carries a custom spec for `category`
 * are skipped silently — the multi-element selection survives a
 * preset switch on one of its members without crashing the editor.
 */
function snapshotLaneValues(
  refs: ReadonlyArray<KeyframeRef>,
  laneKey: LaneKey,
  reader: BatchKeyframeReader,
  category: AnimationCategory,
): LaneValue[] {
  const out: LaneValue[] = [];
  for (const ref of refs) {
    if (ref.lane !== laneKey) continue;
    const animations = reader.getElementAnimations(ref.elementId);
    const spec = readCustomSpecForCategory(animations, category);
    if (!spec) continue;
    const kf = spec.keyframes[ref.index];
    if (!kf) continue;
    out.push(extractLaneValue(kf, laneKey));
  }
  return out;
}

function snapshotEasings(
  refs: ReadonlyArray<KeyframeRef>,
  reader: BatchKeyframeReader,
  category: AnimationCategory,
): Array<AnimationEasing | undefined> {
  const out: Array<AnimationEasing | undefined> = [];
  for (const ref of refs) {
    const animations = reader.getElementAnimations(ref.elementId);
    const spec = readCustomSpecForCategory(animations, category);
    if (!spec) continue;
    const kf = spec.keyframes[ref.index];
    if (!kf) continue;
    out.push(kf.easing);
  }
  return out;
}

function allEasingsEqual(
  easings: ReadonlyArray<AnimationEasing | undefined>,
): boolean {
  if (easings.length <= 1) return true;
  const first = easings[0];
  for (let i = 1; i < easings.length; i += 1) {
    if (easings[i] !== first) return false;
  }
  return true;
}

export function BatchKeyframePropertyEditor({
  activeKeyframes,
  reader,
  category,
  onBatchSetValue,
  onBatchSetEasing,
  onBatchDelete,
  onClose,
}: BatchKeyframePropertyEditorProps): JSX.Element | null {
  // Lanes that any selected ref touches — the editor renders one row
  // per lane in the canonical `LANE_KEYS` order so the layout stays
  // stable across selection changes.
  const lanes: LaneKey[] = useMemo(() => {
    const present = new Set<LaneKey>();
    for (const ref of activeKeyframes) {
      if (isLaneKey(ref.lane)) present.add(ref.lane);
    }
    return LANE_KEYS.filter((lane) => present.has(lane));
  }, [activeKeyframes]);

  // Per-lane snapshot of every ref's current value on that lane.
  // Recomputed on every render so external writes (paste, drag) keep
  // the displayed values fresh without explicit subscriptions.
  const laneSnapshots: ReadonlyArray<LaneSnapshot> = useMemo(() => {
    return lanes.map((laneKey) => ({
      laneKey,
      values: snapshotLaneValues(activeKeyframes, laneKey, reader, category),
    }));
  }, [activeKeyframes, lanes, reader, category]);

  const easings = useMemo(
    () => snapshotEasings(activeKeyframes, reader, category),
    [activeKeyframes, reader, category],
  );
  const easingsEqual = allEasingsEqual(easings);
  const sharedEasing: AnimationEasing | undefined = easingsEqual
    ? easings[0]
    : undefined;

  const handleEasingChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      const raw = e.target.value;
      if (raw === '') {
        onBatchSetEasing(null);
        return;
      }
      if (
        raw === 'linear' ||
        raw === 'ease-in' ||
        raw === 'ease-out' ||
        raw === 'ease-in-out'
      ) {
        onBatchSetEasing(raw);
      }
    },
    [onBatchSetEasing],
  );

  if (activeKeyframes.length <= 1) return null;

  return (
    <div
      data-testid="kf-editor-batch"
      data-keyframe-count={activeKeyframes.length}
      className="absolute right-3 top-3 z-10 flex w-72 flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-3 shadow-lg"
    >
      <div className="flex items-center justify-between">
        <div className="text-xs font-medium text-text-primary">
          Editing {activeKeyframes.length} keyframes
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close batch keyframe editor"
          className="rounded p-1 text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
          data-testid="kf-editor-batch-close"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {laneSnapshots.map((snap) => (
        <BatchLaneRow
          key={snap.laneKey}
          laneKey={snap.laneKey}
          values={snap.values}
          onCommit={(value) => onBatchSetValue(snap.laneKey, value)}
        />
      ))}

      <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
        <span>Easing</span>
        <select
          value={easingsEqual && sharedEasing !== undefined ? sharedEasing : ''}
          onChange={handleEasingChange}
          data-testid="kf-editor-batch-easing"
          aria-label={
            easingsEqual ? 'Easing' : 'Easing (mixed across selection)'
          }
          className="h-8 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary outline-none transition-colors focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
        >
          <option value="">
            {easingsEqual ? 'Inherit from spec' : '(mixed)'}
          </option>
          <option value="linear">Linear</option>
          <option value="ease-in">Ease in</option>
          <option value="ease-out">Ease out</option>
          <option value="ease-in-out">Ease in + out</option>
        </select>
      </label>

      <button
        type="button"
        onClick={onBatchDelete}
        className="inline-flex items-center justify-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs text-text-secondary transition-colors hover:border-status-error hover:text-status-error"
        data-testid="kf-editor-batch-delete"
      >
        <Trash2 className="h-3 w-3" />
        Delete {activeKeyframes.length} keyframes
      </button>
    </div>
  );
}

interface BatchLaneRowProps {
  laneKey: LaneKey;
  values: ReadonlyArray<LaneValue>;
  onCommit: (value: LaneValue) => void;
}

function BatchLaneRow({
  laneKey,
  values,
  onCommit,
}: BatchLaneRowProps): JSX.Element | null {
  const meta = LANE_META[laneKey];
  const equal = allValuesEqual(values);
  const first = values[0];
  if (first === undefined) return null;

  if (meta.kind === 'number') {
    const numeric = equal && typeof first === 'number' ? first : 0;
    return (
      <label
        className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary"
        data-testid={'kf-editor-batch-row-' + laneKey}
      >
        <span>{meta.label}</span>
        <NumberInput
          value={numeric}
          isMixed={!equal}
          placeholder={equal ? undefined : '(mixed)'}
          onCommit={(next) => onCommit(next)}
          min={meta.min}
          max={meta.max}
          step={meta.step}
          suffix={meta.unit || undefined}
          data-testid={'kf-editor-batch-value-' + laneKey}
        />
      </label>
    );
  }

  if (meta.kind === 'color') {
    const color = equal && typeof first === 'string' ? first : meta.defaultValue;
    return (
      <label
        className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary"
        data-testid={'kf-editor-batch-row-' + laneKey}
      >
        <span>{meta.label}</span>
        <div
          data-mixed={equal ? 'false' : 'true'}
          data-testid={'kf-editor-batch-value-' + laneKey}
          title={equal ? undefined : '(mixed)'}
        >
          <ColorInput
            value={color}
            onCommit={(next) => onCommit(next)}
          />
        </div>
      </label>
    );
  }

  // Shadow lane: surface a triplet of inputs — only the field whose
  // values differ across the selection is marked mixed, so the
  // operator can equalise (e.g.) blur without overwriting Y or color.
  const shadows: ShadowValue[] = values.filter(
    (v): v is ShadowValue =>
      typeof v === 'object' && v !== null && 'y' in v,
  );
  const ySet = new Set(shadows.map((s) => s.y));
  const blurSet = new Set(shadows.map((s) => s.blur));
  const colorSet = new Set(shadows.map((s) => s.color));
  const yEqual = ySet.size <= 1;
  const blurEqual = blurSet.size <= 1;
  const colorEqual = colorSet.size <= 1;
  const baseShadow: ShadowValue =
    shadows[0] ?? (meta.defaultValue as ShadowValue);

  const commitShadow = (patch: Partial<ShadowValue>): void => {
    // For mixed fields the operator's typed value WINS and replaces
    // the patched key for every selected ref; the unchanged keys keep
    // their per-ref existing values via the `setLaneValue` round-trip
    // applied inside `onBatchSetValue` -> `setLaneValue` (which reads
    // the live keyframe before writing).
    const next: ShadowValue = {
      y: patch.y ?? baseShadow.y,
      blur: patch.blur ?? baseShadow.blur,
      color: patch.color ?? baseShadow.color,
    };
    onCommit(next);
  };

  return (
    <div
      className="flex flex-col gap-2"
      data-testid={'kf-editor-batch-row-' + laneKey}
    >
      <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
        <span>Offset Y</span>
        <NumberInput
          value={yEqual ? baseShadow.y : 0}
          isMixed={!yEqual}
          placeholder={yEqual ? undefined : '(mixed)'}
          onCommit={(y) => commitShadow({ y })}
          min={-50}
          max={50}
          step={1}
          suffix="px"
          data-testid={'kf-editor-batch-value-' + laneKey + '-y'}
        />
      </label>
      <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
        <span>Blur</span>
        <NumberInput
          value={blurEqual ? baseShadow.blur : 0}
          isMixed={!blurEqual}
          placeholder={blurEqual ? undefined : '(mixed)'}
          onCommit={(blur) => commitShadow({ blur })}
          min={0}
          max={50}
          step={1}
          suffix="px"
          data-testid={'kf-editor-batch-value-' + laneKey + '-blur'}
        />
      </label>
      <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
        <span>Color</span>
        <div
          data-mixed={colorEqual ? 'false' : 'true'}
          data-testid={'kf-editor-batch-value-' + laneKey + '-color'}
          title={colorEqual ? undefined : '(mixed)'}
        >
          <ColorInput
            value={
              colorEqual && typeof baseShadow.color === 'string'
                ? baseShadow.color
                : (LANE_META.shadow.defaultValue as ShadowValue).color
            }
            onCommit={(color) => commitShadow({ color })}
          />
        </div>
      </label>
    </div>
  );
}
