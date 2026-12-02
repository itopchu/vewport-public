'use client';

import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  GripVertical,
  Magnet,
  Maximize2,
  Plus,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { PlaylistItem } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import type { PlaylistItemDisplay } from './item-display';
import { DurationInput } from './DurationInput';
import {
  MAX_DURATION_SECONDS,
  MIN_DURATION_SECONDS,
  formatDurationCompact,
} from './duration-units';
import {
  DEFAULT_ZOOM_INDEX,
  TIMELINE_UNITS,
  ZOOM_LEVELS,
  clampZoomIndex,
  fitZoomIndex,
  formatTickLabel,
  pxPerSecForZoom,
  snapSeconds,
  tickStep,
  type TimelineUnit,
} from './timeline-scale';
import { useTimelineAutoScroll } from './useTimelineAutoScroll';

interface PlaylistTimelineProps {
  items: PlaylistItem[];
  displayByItemId: Map<string, PlaylistItemDisplay>;
  playlistDefaultDuration: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onReorder: (event: DragEndEvent) => void;
  onPatch: (id: string, patch: { durationSecondsOverride?: number | null }) => void;
  /** Playhead position in seconds from the start of the playlist. */
  currentTime: number;
  /** Called when the user scrubs the playhead (click ruler / drag). */
  onSeek: (seconds: number) => void;
  /**
   * Called when the operator clicks a "+ Gap" splitter between two
   * clips. `insertAtIndex` is the position where the new gap should
   * land (0 = before everything, items.length = at the end);
   * `durationSeconds` is already validated/clamped on the editor side.
   * Optional — the splitters are hidden if not provided.
   */
  onInsertGap?: (insertAtIndex: number, durationSeconds: number) => void;
}

// Minimum on-screen clip width — a *visual legibility* floor only, applied
// purely to the rendered box so a very short clip's label stays readable.
// It deliberately does NOT change the time→pixel mapping: clips are
// absolutely positioned by their absolute start time (`clipStart*pxPerSec`)
// and the track's width is exactly `totalSeconds*pxPerSec`, so the ruler
// ticks, clips, and playhead share ONE coordinate system. Were this floor
// fed back into layout (the old `flex` row did exactly that), short clips
// would push everything right of the time axis they represent.
const MIN_CLIP_PX = 56;
// Fixed pixel height of the clip lane. Clips are absolutely positioned (so
// they no longer contribute to the track's intrinsic height), hence the
// lane needs an explicit height to reserve vertical space.
const TRACK_HEIGHT_PX = 56;
// Sourced from duration-units.ts so the timeline drag-handle clamp
// matches what the unit picker and the API DTOs accept (1 s..90 days).
const MIN_DURATION = MIN_DURATION_SECONDS;
const MAX_DURATION = MAX_DURATION_SECONDS;

function effectiveDuration(item: PlaylistItem, fallback: number): number {
  return item.durationSecondsOverride ?? fallback;
}

/** Running start offset (seconds) for every item, plus the grand total. */
function clipBoundaries(
  items: PlaylistItem[],
  fallback: number,
): { starts: number[]; total: number } {
  const starts: number[] = [];
  let acc = 0;
  for (const it of items) {
    starts.push(acc);
    acc += effectiveDuration(it, fallback);
  }
  return { starts, total: acc };
}

export function PlaylistTimeline({
  items,
  displayByItemId,
  playlistDefaultDuration,
  selectedId,
  onSelect,
  onReorder,
  onPatch,
  currentTime,
  onSeek,
  onInsertGap,
}: PlaylistTimelineProps): JSX.Element {
  const tTimeline = useTranslations('playlists.timeline');
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Zoom + snap + ruler unit are timeline-local view state; they never
  // leave this component because nothing else needs them.
  const [zoomIndex, setZoomIndex] = useState(DEFAULT_ZOOM_INDEX);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [rulerUnit, setRulerUnit] = useState<TimelineUnit>('auto');
  const pxPerSec = pxPerSecForZoom(zoomIndex);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);

  const { starts, total } = useMemo(
    () => clipBoundaries(items, playlistDefaultDuration),
    [items, playlistDefaultDuration],
  );
  const totalSeconds = total;

  const step = tickStep(totalSeconds, pxPerSec);
  const ticks = useMemo(() => {
    const out: number[] = [];
    for (let s = 0; s <= totalSeconds; s += step) out.push(s);
    return out;
  }, [totalSeconds, step]);

  // Magnetic snap targets: every ruler tick plus every clip boundary.
  const snapTargets = useMemo(() => {
    const set = new Set<number>(ticks);
    for (const s of starts) set.add(s);
    set.add(totalSeconds);
    return Array.from(set).sort((a, b) => a - b);
  }, [ticks, starts, totalSeconds]);

  const ids = items.map((i) => i.id);
  const trackWidth = Math.max(totalSeconds * pxPerSec, 320);

  // Zoom changes are anchored on the playhead: we note where the playhead
  // sits inside the viewport BEFORE the scale change and restore that
  // screen position AFTER the track has re-rendered at the new width
  // (scrollLeft can only be applied then — the browser clamps it against
  // the OLD scrollWidth otherwise). Without this, zooming out of a long
  // playlist teleports the operator away from the moment they were editing.
  const pendingScrollLeftRef = useRef<number | null>(null);
  const zoomTo = useCallback(
    (nextIndexRaw: number): void => {
      const next = clampZoomIndex(nextIndexRaw);
      if (next === zoomIndex) return;
      const el = scrollRef.current;
      if (el) {
        const prevPx = pxPerSecForZoom(zoomIndex);
        const nextPx = pxPerSecForZoom(next);
        const t = Math.max(0, Math.min(totalSeconds, currentTime));
        const playheadScreenX = t * prevPx - el.scrollLeft;
        pendingScrollLeftRef.current = t * nextPx - playheadScreenX;
      }
      setZoomIndex(next);
    },
    [zoomIndex, totalSeconds, currentTime],
  );
  useLayoutEffect(() => {
    const pending = pendingScrollLeftRef.current;
    if (pending === null) return;
    pendingScrollLeftRef.current = null;
    const el = scrollRef.current;
    if (el) el.scrollLeft = Math.max(0, pending);
  }, [zoomIndex]);

  const handleZoomIn = useCallback((): void => {
    zoomTo(zoomIndex + 1);
  }, [zoomTo, zoomIndex]);
  const handleZoomOut = useCallback((): void => {
    zoomTo(zoomIndex - 1);
  }, [zoomTo, zoomIndex]);
  const handleZoomFit = useCallback((): void => {
    const containerPx = scrollRef.current?.clientWidth ?? 0;
    zoomTo(fitZoomIndex(totalSeconds, containerPx));
  }, [zoomTo, totalSeconds]);

  // Scrub by translating a pointer x within the ruler/track into seconds.
  const seekFromClientX = useCallback(
    (clientX: number): void => {
      const el = rulerRef.current;
      if (!el || pxPerSec <= 0) return;
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left;
      const raw = Math.max(0, Math.min(totalSeconds, x / pxPerSec));
      onSeek(snapEnabled ? snapSeconds(raw, snapTargets, pxPerSec) : raw);
    },
    [pxPerSec, totalSeconds, onSeek, snapEnabled, snapTargets],
  );

  return (
    <div className="rounded-xl border border-border bg-bg-secondary">
      {/* Toolbar: snap toggle + zoom controls. */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-2 py-1.5">
        <button
          type="button"
          onClick={() => setSnapEnabled((s) => !s)}
          aria-pressed={snapEnabled}
          data-testid="playlist-timeline-snap-toggle"
          className={cn(
            'flex items-center gap-1.5 rounded-md border px-2 py-1 text-3xs font-medium transition-colors',
            snapEnabled
              ? 'border-accent-primary bg-accent-primary-muted text-accent-primary'
              : 'border-border bg-bg-primary text-text-tertiary hover:text-text-secondary',
          )}
          title={tTimeline('snapToggleAria')}
        >
          <Magnet className="h-3.5 w-3.5" />
          <span>{tTimeline('snapLabel')}</span>
        </button>

        <div className="flex items-center gap-1">
          {/* Ruler unit — how tick + playhead labels are written. */}
          <select
            value={rulerUnit}
            onChange={(e) => setRulerUnit(e.target.value as TimelineUnit)}
            aria-label={tTimeline('unitAria')}
            title={tTimeline('unitAria')}
            data-testid="playlist-timeline-unit"
            className="mr-1 h-6 rounded-md border border-border bg-bg-primary px-1 text-3xs text-text-secondary outline-none transition-colors hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent-primary-muted"
          >
            {TIMELINE_UNITS.map((u) => (
              <option key={u} value={u}>
                {tTimeline(
                  u === 'auto'
                    ? 'unitAuto'
                    : u === 'seconds'
                      ? 'unitSeconds'
                      : u === 'minutes'
                        ? 'unitMinutes'
                        : 'unitHours',
                )}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleZoomOut}
            disabled={zoomIndex <= 0}
            data-testid="playlist-timeline-zoom-out"
            aria-label={tTimeline('zoomOutAria')}
            className="rounded-md border border-border bg-bg-primary p-1 text-text-tertiary transition-colors hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span
            className="w-10 text-center font-mono text-3xs text-text-tertiary"
            data-testid="playlist-timeline-zoom-level"
            aria-live="polite"
          >
            {tTimeline('zoomLevel', {
              // Sub-default levels (0.5–2 px/s) are tiny fractions of the
              // 14 px/s baseline; one decimal would render them all as "0×",
              // so small ratios keep two decimals.
              x:
                pxPerSec >= ZOOM_LEVELS[DEFAULT_ZOOM_INDEX]!
                  ? Math.round((pxPerSec / ZOOM_LEVELS[DEFAULT_ZOOM_INDEX]!) * 10) / 10
                  : Math.round((pxPerSec / ZOOM_LEVELS[DEFAULT_ZOOM_INDEX]!) * 100) / 100,
            })}
          </span>
          <button
            type="button"
            onClick={handleZoomIn}
            disabled={zoomIndex >= ZOOM_LEVELS.length - 1}
            data-testid="playlist-timeline-zoom-in"
            aria-label={tTimeline('zoomInAria')}
            className="rounded-md border border-border bg-bg-primary p-1 text-text-tertiary transition-colors hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleZoomFit}
            data-testid="playlist-timeline-zoom-fit"
            aria-label={tTimeline('zoomFitAria')}
            className="rounded-md border border-border bg-bg-primary p-1 text-text-tertiary transition-colors hover:text-text-primary"
            title={tTimeline('zoomFitAria')}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        data-testid="playlist-timeline-scroll"
        className="overflow-x-auto"
      >
        <div className="relative" style={{ minWidth: trackWidth }}>
          {/* Time ruler — also the scrub surface. */}
          <TimelineRuler
            ref={rulerRef}
            ticks={ticks}
            pxPerSec={pxPerSec}
            totalSeconds={totalSeconds}
            step={step}
            unit={rulerUnit}
            seekFromClientX={seekFromClientX}
            scrollRef={scrollRef}
          />

          {/* Clip track. Clips are absolutely positioned ON the time axis
              (left = clipStart*pxPerSec, width = dur*pxPerSec) inside a box
              that is exactly `trackWidth` (= totalSeconds*pxPerSec) wide, so
              clips, ruler ticks, and the playhead all map 1:1 through
              pxPerSec — the playhead can no longer drift away from the clip
              it represents. The "+ Gap" splitters are absolute overlays at
              each clip boundary, so they too add ZERO track width. */}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={onReorder}
          >
            <SortableContext items={ids} strategy={horizontalListSortingStrategy}>
              <div
                data-testid="playlist-timeline-track"
                className="relative my-2"
                style={{ width: trackWidth, height: TRACK_HEIGHT_PX }}
              >
                {items.map((item, index) => (
                  <TimelineClip
                    key={item.id}
                    item={item}
                    display={displayByItemId.get(item.id) ?? { name: null, isGap: false, hasVideo: null, composition: null }}
                    durationSec={effectiveDuration(item, playlistDefaultDuration)}
                    isOverride={item.durationSecondsOverride !== null}
                    selected={item.id === selectedId}
                    pxPerSec={pxPerSec}
                    snapEnabled={snapEnabled}
                    clipStart={starts[index] ?? 0}
                    snapTargets={snapTargets}
                    scrollRef={scrollRef}
                    onSelect={onSelect}
                    onSeek={onSeek}
                    onCommitDuration={(seconds) =>
                      onPatch(item.id, { durationSecondsOverride: seconds })
                    }
                  />
                ))}
                {/* "+ Gap" boundary overlays. One per insert slot (leading,
                    between each pair, trailing) — anchored at the boundary's
                    absolute time so they never widen the track. Hidden when
                    the consumer doesn't support inserts. */}
                {onInsertGap &&
                  items.map((_, index) => (
                    <GapSplitter
                      key={'gap-' + index}
                      insertAtIndex={index}
                      boundaryPx={(starts[index] ?? 0) * pxPerSec}
                      onInsertGap={onInsertGap}
                      edge={index === 0 ? 'leading' : 'between'}
                    />
                  ))}
                {onInsertGap && (
                  <GapSplitter
                    insertAtIndex={items.length}
                    boundaryPx={totalSeconds * pxPerSec}
                    onInsertGap={onInsertGap}
                    edge="trailing"
                  />
                )}
              </div>
            </SortableContext>
          </DndContext>

          {/* Playhead — vertical line spanning ruler + track. Drawn last
              so it floats above the clips; pointer-events only on its
              grab handle so clips below stay clickable. */}
          <Playhead
            currentTime={currentTime}
            pxPerSec={pxPerSec}
            totalSeconds={totalSeconds}
            step={step}
            onSeek={onSeek}
            seekFromClientX={seekFromClientX}
            scrollRef={scrollRef}
            label={tTimeline('playheadAria')}
            // Formatted HERE at the component boundary (the parent page
            // hands us raw seconds) so the label/aria-valuetext always
            // matches the operator's chosen ruler unit.
            timeLabel={formatTickLabel(currentTime, rulerUnit, step)}
          />
        </div>
      </div>
    </div>
  );
}

interface TimelineRulerProps {
  ticks: number[];
  pxPerSec: number;
  totalSeconds: number;
  /** Current tick step (seconds) — drives the `auto` unit's label format. */
  step: number;
  /** Operator-chosen ruler unit for tick labels. */
  unit: TimelineUnit;
  seekFromClientX: (clientX: number) => void;
  /** The horizontal scroll container — edge-drag auto-scroll target. */
  scrollRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * The second-tick ruler. Doubles as the click/drag scrub surface.
 *
 * Memoised: the tick row only depends on ticks/scale, so it must NOT re-render
 * when the parent re-renders for an unrelated reason (clip selection, playhead
 * scrub). Combined with the {@link MAX_TICKS} cap this keeps the ruler cheap on
 * long playlists and during interaction.
 */
const TimelineRuler = memo(
  forwardRef<HTMLDivElement, TimelineRulerProps>(function TimelineRuler(
    { ticks, pxPerSec, totalSeconds, step, unit, seekFromClientX, scrollRef },
    ref,
  ): JSX.Element {
    const draggingRef = useRef(false);
    const autoScroll = useTimelineAutoScroll(scrollRef, seekFromClientX);

    const onPointerDown = useCallback(
      (e: React.PointerEvent): void => {
        draggingRef.current = true;
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        autoScroll.start(e.clientX);
        seekFromClientX(e.clientX);
      },
      [seekFromClientX, autoScroll],
    );
    const onPointerMove = useCallback(
      (e: React.PointerEvent): void => {
        if (!draggingRef.current) return;
        autoScroll.update(e.clientX);
        seekFromClientX(e.clientX);
      },
      [seekFromClientX, autoScroll],
    );
    const onPointerUp = useCallback(
      (e: React.PointerEvent): void => {
        draggingRef.current = false;
        autoScroll.stop();
        (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
      },
      [autoScroll],
    );

    return (
      <div
        ref={ref}
        data-testid="playlist-timeline-ruler"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="relative h-6 cursor-pointer border-b border-border bg-bg-tertiary/40"
        style={{ minWidth: Math.max(totalSeconds * pxPerSec, 320) }}
      >
        {ticks.map((s) => (
          <div
            key={s}
            className="pointer-events-none absolute top-0 flex h-full flex-col justify-end"
            style={{ left: s * pxPerSec }}
          >
            <span className="absolute left-1 top-0.5 font-mono text-3xs text-text-tertiary">
              {formatTickLabel(s, unit, step)}
            </span>
            <span className="h-1.5 w-px bg-border" />
          </div>
        ))}
      </div>
    );
  }),
);
TimelineRuler.displayName = 'TimelineRuler';

interface PlayheadProps {
  currentTime: number;
  pxPerSec: number;
  totalSeconds: number;
  step: number;
  onSeek: (seconds: number) => void;
  seekFromClientX: (clientX: number) => void;
  /** The horizontal scroll container — edge-drag auto-scroll target. */
  scrollRef: React.RefObject<HTMLDivElement | null>;
  label: string;
  timeLabel: string;
}

/**
 * The draggable vertical scrubber. It is a slider in the accessibility
 * tree: arrow keys nudge by 1s, Home/End jump to the playlist's ends,
 * PageUp/PageDown step by one ruler tick.
 */
function Playhead({
  currentTime,
  pxPerSec,
  totalSeconds,
  step,
  onSeek,
  seekFromClientX,
  scrollRef,
  label,
  timeLabel,
}: PlayheadProps): JSX.Element {
  const draggingRef = useRef(false);
  const autoScroll = useTimelineAutoScroll(scrollRef, seekFromClientX);
  const left = Math.max(0, Math.min(totalSeconds, currentTime)) * pxPerSec;

  const onPointerDown = useCallback(
    (e: React.PointerEvent): void => {
      e.stopPropagation();
      draggingRef.current = true;
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      autoScroll.start(e.clientX);
    },
    [autoScroll],
  );
  const onPointerMove = useCallback(
    (e: React.PointerEvent): void => {
      if (!draggingRef.current) return;
      autoScroll.update(e.clientX);
      seekFromClientX(e.clientX);
    },
    [seekFromClientX, autoScroll],
  );
  const onPointerUp = useCallback(
    (e: React.PointerEvent): void => {
      draggingRef.current = false;
      autoScroll.stop();
      (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
    },
    [autoScroll],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent): void => {
      let next: number | null = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = currentTime + 1;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = currentTime - 1;
      else if (e.key === 'PageUp') next = currentTime + step;
      else if (e.key === 'PageDown') next = currentTime - step;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = totalSeconds;
      if (next === null) return;
      e.preventDefault();
      onSeek(Math.max(0, Math.min(totalSeconds, next)));
    },
    [currentTime, step, totalSeconds, onSeek],
  );

  return (
    <div
      data-testid="playlist-timeline-playhead"
      className="pointer-events-none absolute inset-y-0 z-10"
      style={{ left, width: '0.0625rem' }}
    >
      {/* Vertical line. */}
      <span aria-hidden className="absolute inset-y-0 left-0 w-px bg-accent-primary" />
      {/* Grab handle — the only pointer-interactive part so clips stay
          clickable through the rest of the playhead column. The slider
          element is an INVISIBLE 1.75rem hit area (2.75rem on coarse/touch
          pointers, honouring the 44px touch-target floor) centred on the
          line; the 0.75rem visual cap nests inside it so the grab target
          grew without the playhead looking any heavier. Focus styling is
          forwarded to the visual cap so the ring hugs what the user sees. */}
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.round(totalSeconds)}
        aria-valuenow={Math.round(currentTime)}
        aria-valuetext={timeLabel}
        data-testid="playlist-timeline-playhead-handle"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        className="pointer-events-auto absolute top-0 flex h-7 w-7 cursor-ew-resize items-start justify-center outline-none left-[-0.875rem] [&:focus-visible>span]:ring-2 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:left-[-1.375rem]"
        title={timeLabel}
      >
        <span
          aria-hidden
          className="h-3 w-3 rounded-b-sm bg-accent-primary ring-accent-primary-muted"
        />
      </div>
    </div>
  );
}

interface TimelineClipProps {
  item: PlaylistItem;
  display: PlaylistItemDisplay;
  durationSec: number;
  isOverride: boolean;
  selected: boolean;
  pxPerSec: number;
  snapEnabled: boolean;
  clipStart: number;
  snapTargets: number[];
  /** The horizontal scroll container — edge-drag auto-scroll target for
   *  the resize grip (dnd-kit reorders have their own auto-scroll). */
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onSelect: (id: string) => void;
  /** Move the shared playback clock — used so clicking a clip seeks the
   *  preview to that clip's start, not just selects it. */
  onSeek: (seconds: number) => void;
  onCommitDuration: (seconds: number) => void;
}

function TimelineClip({
  item,
  display,
  durationSec,
  isOverride,
  selected,
  pxPerSec,
  snapEnabled,
  clipStart,
  snapTargets,
  scrollRef,
  onSelect,
  onSeek,
  onCommitDuration,
}: TimelineClipProps): JSX.Element {
  const tTimeline = useTranslations('playlists.timeline');
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id });

  // Live width while the user drags the right-edge grip. null = use the
  // committed duration. Kept local so the resize is 60fps without a
  // round-trip to the store on every pointermove.
  const [liveSec, setLiveSec] = useState<number | null>(null);
  // `startScroll` makes the delta scroll-aware: while edge auto-scroll
  // moves the strip under a stationary pointer, the dragged edge's true
  // travel is pointer delta PLUS scrolled distance.
  const resizeRef = useRef<{
    startX: number;
    startSec: number;
    startScroll: number;
  } | null>(null);

  const shownSec = liveSec ?? durationSec;
  // The clip's TIME footprint — this is the only width that maps to the
  // axis. Position is absolute on the time axis (`left = clipStart*pxPerSec`).
  const timeWidthPx = shownSec * pxPerSec;
  const isGap = display.isGap;

  // Re-derive the live duration from a pointer x. Reads the container's
  // CURRENT scrollLeft on every call, so both a pointermove and an
  // auto-scroll frame (stationary pointer, strip sliding underneath)
  // resolve to the same truth.
  const applyResizeAt = useCallback(
    (clientX: number): void => {
      const st = resizeRef.current;
      if (!st || pxPerSec <= 0) return;
      const scrollDelta = (scrollRef.current?.scrollLeft ?? st.startScroll) - st.startScroll;
      const deltaSec = (clientX - st.startX + scrollDelta) / pxPerSec;
      let next = st.startSec + deltaSec;
      if (snapEnabled) {
        // The dragged edge sits at `clipStart + duration`; snap that
        // absolute boundary, then translate back to a duration so the
        // clip magnetises to ticks and neighbouring boundaries.
        const snappedEdge = snapSeconds(clipStart + next, snapTargets, pxPerSec);
        next = snappedEdge - clipStart;
      }
      const clamped = Math.round(Math.min(MAX_DURATION, Math.max(MIN_DURATION, next)));
      setLiveSec(clamped);
    },
    [pxPerSec, snapEnabled, clipStart, snapTargets, scrollRef],
  );

  const autoScroll = useTimelineAutoScroll(scrollRef, applyResizeAt);

  const onResizePointerDown = useCallback(
    (e: React.PointerEvent): void => {
      // Don't let dnd-kit pick this up as a drag-to-reorder.
      e.stopPropagation();
      e.preventDefault();
      (e.target as Element).setPointerCapture?.(e.pointerId);
      resizeRef.current = {
        startX: e.clientX,
        startSec: durationSec,
        startScroll: scrollRef.current?.scrollLeft ?? 0,
      };
      autoScroll.start(e.clientX);
      setLiveSec(durationSec);
    },
    [durationSec, scrollRef, autoScroll],
  );

  const onResizePointerMove = useCallback(
    (e: React.PointerEvent): void => {
      if (!resizeRef.current) return;
      autoScroll.update(e.clientX);
      applyResizeAt(e.clientX);
    },
    [autoScroll, applyResizeAt],
  );

  const onResizePointerUp = useCallback(
    (e: React.PointerEvent): void => {
      const st = resizeRef.current;
      resizeRef.current = null;
      autoScroll.stop();
      (e.target as Element).releasePointerCapture?.(e.pointerId);
      if (st && liveSec !== null && liveSec !== durationSec) {
        onCommitDuration(liveSec);
      }
      setLiveSec(null);
    },
    [liveSec, durationSec, onCommitDuration, autoScroll],
  );

  // A cancelled pointer (e.g. the browser reclaims the gesture) discards
  // the live resize instead of committing a half-finished duration.
  const onResizePointerCancel = useCallback(
    (e: React.PointerEvent): void => {
      resizeRef.current = null;
      autoScroll.stop();
      (e.target as Element).releasePointerCapture?.(e.pointerId);
      setLiveSec(null);
    },
    [autoScroll],
  );

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    left: clipStart * pxPerSec,
    width: timeWidthPx,
    // Visual legibility floor ONLY: a very short clip is still drawn at least
    // MIN_CLIP_PX wide so its label reads, but because the clip is absolutely
    // positioned this never shifts its neighbours off the time axis.
    minWidth: MIN_CLIP_PX,
    opacity: isDragging ? 0.6 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-testid={'playlist-timeline-clip-' + item.id}
      aria-label={tTimeline('dragReorderAria')}
      onClick={() => {
        // Select AND drive the shared clock to this clip's start so the
        // preview jumps to the clicked clip (the strip used to feel "dead"
        // because selection alone never moved the preview).
        onSelect(item.id);
        onSeek(clipStart);
      }}
      // The WHOLE clip is the drag-to-reorder handle. dnd-kit's PointerSensor
      // activation distance (5px) keeps a tap (seek/select above) distinct
      // from a drag, so spreading the listeners here doesn't swallow clicks.
      // `touch-none` stops the browser from scrolling/zooming the strip out
      // from under a touch-drag. The right-edge resize grip stops propagation,
      // so dragging it still resizes rather than reorders.
      {...attributes}
      {...listeners}
      className={cn(
        'group absolute inset-y-0 flex cursor-grab touch-none flex-col overflow-hidden rounded-md border bg-bg-primary transition-colors active:cursor-grabbing',
        selected
          ? 'border-accent-primary ring-2 ring-accent-primary-muted'
          : isGap
            ? 'border-dashed border-border hover:border-accent-primary/60'
            : 'border-border hover:border-accent-primary/60',
      )}
    >
      {isGap && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(45deg,transparent,transparent_3px,var(--border-1)_3px,var(--border-1)_4px)] opacity-40"
        />
      )}
      <div className="relative flex items-center gap-1 px-1.5 pt-1.5">
        {/* Purely decorative drag affordance — the whole clip is the drag
            handle now (listeners live on the container), so this is a hint,
            not an interactive element. */}
        <GripVertical
          aria-hidden
          className="h-3.5 w-3.5 shrink-0 text-text-tertiary opacity-0 transition group-hover:opacity-100"
        />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-primary">
          {isGap ? (
            <span className="italic text-text-tertiary">{tTimeline('clipGap')}</span>
          ) : (
            display.name ?? (
              <span className="italic text-text-tertiary">{tTimeline('clipMissing')}</span>
            )
          )}
        </span>
      </div>
      <div className="relative mt-auto px-1.5 pb-1.5">
        <span
          className={cn(
            'font-mono text-3xs',
            isOverride || liveSec !== null
              ? 'text-accent-primary'
              : 'text-text-tertiary',
          )}
        >
          {/* Compact natural-unit string so a 90-second clip reads
              "1 min 30 s" instead of "90s" — keeps the timeline label
              true to whatever unit the operator entered. */}
          {formatDurationCompact(shownSec)}
        </span>
      </div>

      {/* Right-edge resize grip — drag to change this clip's duration. */}
      <div
        role="separator"
        aria-label={tTimeline('resizeAria')}
        data-testid={'playlist-timeline-resize-' + item.id}
        onPointerDown={onResizePointerDown}
        onPointerMove={onResizePointerMove}
        onPointerUp={onResizePointerUp}
        onPointerCancel={onResizePointerCancel}
        className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-transparent transition-colors hover:bg-accent-primary/40"
      />
    </div>
  );
}

interface GapSplitterProps {
  insertAtIndex: number;
  /**
   * Absolute x (px) of the clip boundary this splitter sits on, measured
   * from the track's left edge on the SAME time axis as the clips
   * (`boundary*pxPerSec`). The splitter is an absolute overlay centred on
   * this x so it adds ZERO width to the track — keeping the time axis and
   * the laid-out content in one coordinate system.
   */
  boundaryPx: number;
  onInsertGap: (insertAtIndex: number, durationSeconds: number) => void;
  /**
   * Where the splitter sits relative to the rest of the strip. Used
   * to vary the affordance — `leading` and `trailing` get a tiny "+"
   * button visible at rest because there is no neighbouring grip to
   * suggest "drop here"; the `between` variant only reveals on hover
   * to keep the strip uncluttered.
   */
  edge: 'leading' | 'between' | 'trailing';
}

/**
 * Inter-clip "+ Gap" affordance. Click reveals an inline popover with a
 * duration field; commit inserts a new blank-screen item at the chosen
 * slot. Defaults to a 5-second gap because that is the value users
 * almost always pick (long enough to read, short enough to not feel
 * like a dead playlist).
 *
 * Keyboard: the trigger is a plain button (Enter / Space). Inside the
 * popover, Enter commits, Escape cancels.
 */
function GapSplitter({
  insertAtIndex,
  boundaryPx,
  onInsertGap,
  edge,
}: GapSplitterProps): JSX.Element {
  const tGap = useTranslations('playlists.editor.gapSplitter');
  const [open, setOpen] = useState(false);
  const [pendingSeconds, setPendingSeconds] = useState<number | null>(5);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Click-outside closes the popover so the operator doesn't get stuck
  // with a stray edit form floating over the strip.
  useEffect(() => {
    if (!open) return;
    const onDocPointer = (e: PointerEvent): void => {
      const root = containerRef.current;
      if (!root) return;
      if (e.target instanceof Node && root.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDocPointer);
    return (): void => {
      document.removeEventListener('pointerdown', onDocPointer);
    };
  }, [open]);

  const commit = (): void => {
    const secs = pendingSeconds ?? 5;
    const clamped = Math.max(
      MIN_DURATION_SECONDS,
      Math.min(MAX_DURATION_SECONDS, Math.round(secs)),
    );
    onInsertGap(insertAtIndex, clamped);
    setOpen(false);
  };

  // Reveal-on-hover for the inner splitters keeps the strip clean;
  // the leading/trailing slots are always visible because they are
  // the only quick way to insert at the very ends without dragging.
  //
  // Hover-gated ONLY where a pointer exists. Touch has no hover, so the plain
  // `opacity-0` this used to carry made every inner "insert gap" control
  // invisible and untappable on a phone (MOBILE.md §3).
  const triggerVisibility =
    edge === 'between' && !open
      ? 'max-lg:opacity-100 lg:opacity-0 lg:hover:opacity-100 lg:focus-within:opacity-100'
      : 'opacity-100';

  return (
    <div
      ref={containerRef}
      style={{ left: boundaryPx }}
      className={cn(
        // Absolute overlay centred on the boundary (translateX(-50%)) so it
        // never widens the track. z-20 keeps the affordance above clips.
        'group absolute inset-y-0 z-20 flex -translate-x-1/2 items-center transition-opacity',
        triggerVisibility,
      )}
      data-testid={'playlist-timeline-gap-splitter-' + insertAtIndex}
    >
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={tGap('insertAria', { position: insertAtIndex + 1 })}
          title={tGap('insertTitle')}
          data-testid={'playlist-timeline-gap-trigger-' + insertAtIndex}
          className={cn(
            'flex h-7 items-center justify-center rounded-md border border-dashed border-border bg-bg-secondary text-text-tertiary transition-colors hover:border-accent-primary hover:text-accent-primary',
            edge === 'between' ? 'w-4' : 'w-6',
          )}
        >
          <Plus className="h-3 w-3" aria-hidden />
        </button>
      ) : (
        <div
          className="z-20 flex items-center gap-1.5 rounded-md border border-accent-primary bg-bg-primary p-1 shadow-lg"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setOpen(false);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            }
          }}
        >
          <span className="text-3xs uppercase tracking-wide text-text-tertiary">
            {tGap('gapLabel')}
          </span>
          <DurationInput
            valueSeconds={pendingSeconds}
            onCommit={(next) => setPendingSeconds(next ?? 5)}
            testId={'playlist-timeline-gap-duration-' + insertAtIndex}
            ariaLabel={tGap('gapDurationAria')}
            compact
          />
          <button
            type="button"
            onClick={commit}
            className="rounded bg-accent-primary px-2 py-0.5 text-3xs font-medium text-[color:var(--accent-on)] hover:bg-accent-primary-hover"
            data-testid={'playlist-timeline-gap-confirm-' + insertAtIndex}
          >
            {tGap('add')}
          </button>
        </div>
      )}
    </div>
  );
}
