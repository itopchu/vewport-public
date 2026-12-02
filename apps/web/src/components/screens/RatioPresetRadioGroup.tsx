'use client';

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { ScreenOrientation } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import {
  RATIO_PRESETS,
  type RatioPresetId,
} from '@/components/screens/useRatioBoundResolution';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

// =============================================================================
// Ratio preset radiogroup — presentation-only over useRatioBoundResolution
// =============================================================================

// Roving-tabindex order: landscape presets, portrait presets, then custom.
const RATIO_LANDSCAPE = RATIO_PRESETS.filter(
  (p) => p.orientation === ScreenOrientation.LANDSCAPE,
);
const RATIO_PORTRAIT = RATIO_PRESETS.filter(
  (p) => p.orientation === ScreenOrientation.PORTRAIT,
);
const RATIO_NAV_ORDER: readonly RatioPresetId[] = [
  ...RATIO_LANDSCAPE.map((p) => p.id),
  ...RATIO_PORTRAIT.map((p) => p.id),
  'custom',
];

export function RatioPresetRadioGroup({
  active,
  onPick,
}: {
  active: RatioPresetId;
  onPick: (id: RatioPresetId) => void;
}): JSX.Element {
  const t = useTranslations('screens');
  const itemRefs = useRef(new Map<RatioPresetId, HTMLButtonElement | null>());

  // Standard radiogroup keyboard model: arrows move focus AND selection,
  // wrapping across the landscape → portrait → custom order.
  const handleKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    id: RatioPresetId,
  ): void => {
    let delta = 0;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') delta = 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') delta = -1;
    if (delta === 0) return;
    event.preventDefault();
    const idx = RATIO_NAV_ORDER.indexOf(id);
    const next = RATIO_NAV_ORDER[(idx + delta + RATIO_NAV_ORDER.length) % RATIO_NAV_ORDER.length];
    if (!next) return; // unreachable — modulo keeps the index in range
    onPick(next);
    itemRefs.current.get(next)?.focus();
  };

  const cardProps = (id: RatioPresetId) => ({
    active: active === id,
    onPick: () => onPick(id),
    onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => handleKeyDown(event, id),
    buttonRef: (el: HTMLButtonElement | null) => {
      itemRefs.current.set(id, el);
    },
  });

  return (
    <div
      role="radiogroup"
      aria-label={t('detail.settings.display.ratioLabel')}
      className="space-y-3"
      data-testid="aspect-preset-grid"
    >
      <div>
        <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-text-tertiary">
          {t('detail.orientation.landscape')}
        </p>
        <div className="grid grid-cols-2 gap-2">
          {RATIO_LANDSCAPE.map((p) => (
            <RatioPresetCard
              key={p.id}
              id={p.id}
              ratioW={p.w}
              ratioH={p.h}
              portrait={false}
              title={`${p.w}:${p.h}`}
              description={t(`detail.settings.display.${p.labelKey}`)}
              {...cardProps(p.id)}
            />
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-text-tertiary">
          {t('detail.orientation.portrait')}
        </p>
        <div className="grid grid-cols-2 gap-2">
          {RATIO_PORTRAIT.map((p) => (
            <RatioPresetCard
              key={p.id}
              id={p.id}
              ratioW={p.w}
              ratioH={p.h}
              portrait
              title={`${p.w}:${p.h}`}
              description={t(`detail.settings.display.${p.labelKey}`)}
              {...cardProps(p.id)}
            />
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <RatioPresetCard
          id="custom"
          title={t('detail.settings.display.ratioPresetCustom')}
          description={t('detail.settings.display.ratioPresetCustomHint')}
          {...cardProps('custom')}
        />
      </div>
    </div>
  );
}

// File-private: the radiogroup is the sole consumer, so this stays unexported
// (Rule 12 — one primary export per file).
function RatioPresetCard({
  id,
  ratioW,
  ratioH,
  portrait = false,
  title,
  description,
  active,
  onPick,
  onKeyDown,
  buttonRef,
}: {
  id: RatioPresetId;
  /** Omitted for the free-form custom card (dashed swatch, no aspect). */
  ratioW?: number;
  ratioH?: number;
  portrait?: boolean;
  title: string;
  description: string;
  active: boolean;
  onPick: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}): JSX.Element {
  const hasRatio = ratioW !== undefined && ratioH !== undefined;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      tabIndex={active ? 0 : -1}
      ref={buttonRef}
      onClick={onPick}
      onKeyDown={onKeyDown}
      data-testid={`aspect-preset-${id}`}
      data-active={active}
      className={cn(
        'flex items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-primary',
        active
          ? 'border-accent-primary bg-accent-primary-muted/30'
          : 'border-border bg-bg-secondary hover:border-accent-primary/60',
      )}
    >
      {/* Mini-screen: exactly ONE dimension is fixed (height for landscape,
          width for portrait) — the other derives from aspect-ratio, so every
          preset renders its true shape instead of an identical square. */}
      <span aria-hidden className="flex h-9 w-14 shrink-0 items-center justify-center">
        <span
          data-testid={`aspect-preset-thumb-${id}`}
          className={cn(
            'rounded-sm border',
            hasRatio ? (portrait ? 'w-4' : 'h-6') : 'h-6 w-8 border-dashed',
            active ? 'border-accent-primary' : 'border-text-tertiary/60',
          )}
          style={hasRatio ? { aspectRatio: `${ratioW} / ${ratioH}` } : undefined}
        />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-text-primary">{title}</span>
        <span className="block text-xs text-text-tertiary">{description}</span>
      </span>
    </button>
  );
}
