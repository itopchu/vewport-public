'use client';

import { useCallback, useEffect, useState } from 'react';
import { ScreenOrientation } from '@vewport/shared-types';

// Width is the operator's reference dimension. Picking a ratio preset rewrites
// height from `round(width * h/w)`; height stays read-only until the operator
// drops to "custom".
export interface RatioPreset {
  id: string;
  w: number;
  h: number;
  orientation: ScreenOrientation;
  labelKey:
    | 'ratioPresetLandscape169'
    | 'ratioPresetLandscape219'
    | 'ratioPresetLandscape43'
    | 'ratioPresetSquare'
    | 'ratioPresetPortrait916'
    | 'ratioPresetPortrait34';
}

// `as const satisfies` (not a `readonly RatioPreset[]` annotation): the
// annotation widens each `id` to `string`, which collapses `RatioPresetId`
// below to plain `string` and silently defeats every exhaustiveness check
// keyed on it — including the icon map in AddScreenModal, where indexing with
// a widened `string` yields `LucideIcon | undefined` under
// `noUncheckedIndexedAccess`. Keeping the ids literal is what makes those
// records provably total.
export const RATIO_PRESETS = [
  { id: '16x9', w: 16, h: 9, orientation: ScreenOrientation.LANDSCAPE, labelKey: 'ratioPresetLandscape169' },
  { id: '21x9', w: 21, h: 9, orientation: ScreenOrientation.LANDSCAPE, labelKey: 'ratioPresetLandscape219' },
  { id: '4x3', w: 4, h: 3, orientation: ScreenOrientation.LANDSCAPE, labelKey: 'ratioPresetLandscape43' },
  { id: '1x1', w: 1, h: 1, orientation: ScreenOrientation.LANDSCAPE, labelKey: 'ratioPresetSquare' },
  { id: '9x16', w: 9, h: 16, orientation: ScreenOrientation.PORTRAIT, labelKey: 'ratioPresetPortrait916' },
  { id: '3x4', w: 3, h: 4, orientation: ScreenOrientation.PORTRAIT, labelKey: 'ratioPresetPortrait34' },
] as const satisfies readonly RatioPreset[];

export type RatioPresetId = (typeof RATIO_PRESETS)[number]['id'] | 'custom';

const RATIO_EPSILON = 0.005;

// Match the screen's current pixel ratio to a known preset. 1920×1080 and
// 3840×2160 both collapse to "16x9" — the preset is the *shape*, not the
// pixel count, so the operator can keep their current resolution untouched
// while changing only orientation/ratio.
export function detectRatioPreset(
  w: number,
  h: number,
  orientation: ScreenOrientation,
): RatioPresetId {
  if (!w || !h) return 'custom';
  for (const p of RATIO_PRESETS) {
    if (p.orientation !== orientation) continue;
    if (Math.abs(p.w / p.h - w / h) < RATIO_EPSILON) return p.id;
  }
  return 'custom';
}

function deriveHeight(width: number, preset: RatioPreset): number {
  return Math.max(240, Math.min(4320, Math.round(width * (preset.h / preset.w))));
}

interface UseRatioBoundResolutionArgs {
  initialW: number;
  initialH: number;
  initialOrientation: ScreenOrientation;
  /** Pushes resolved values into the form (react-hook-form's setValue). */
  onChange: (next: { resolutionW: number; resolutionH: number; orientation: ScreenOrientation }) => void;
}

export function useRatioBoundResolution({
  initialW,
  initialH,
  initialOrientation,
  onChange,
}: UseRatioBoundResolutionArgs) {
  const [preset, setPreset] = useState<RatioPresetId>(() =>
    detectRatioPreset(initialW, initialH, initialOrientation),
  );

  // Re-sync when the underlying screen entity changes (after save / refresh).
  useEffect(() => {
    setPreset(detectRatioPreset(initialW, initialH, initialOrientation));
  }, [initialW, initialH, initialOrientation]);

  const isCustom = preset === 'custom';

  const pickPreset = useCallback(
    (next: RatioPresetId, currentWidth: number): void => {
      setPreset(next);
      if (next === 'custom') return;
      const found = RATIO_PRESETS.find((p) => p.id === next);
      if (!found) return;
      // Width is the reference — preserve it and rederive height. Orientation
      // follows the preset (square sits inside landscape per our enum).
      const width = currentWidth || initialW || 1920;
      onChange({
        resolutionW: width,
        resolutionH: deriveHeight(width, found),
        orientation: found.orientation,
      });
    },
    [initialW, onChange],
  );

  const changeWidth = useCallback(
    (nextW: number): void => {
      // Under "custom" there is nothing to derive: height and orientation are
      // operator-owned (both inputs are editable) and width is already written
      // by the caller's own react-hook-form `register` onChange. Emitting here
      // would re-seed height/orientation from the SAVED screen and silently
      // discard an in-progress edit — e.g. a 1920×1200 screen where the
      // operator types height 1300 and then adjusts width would snap back to
      // 1200. Stay silent instead of guessing values this hook does not own.
      if (preset === 'custom') return;
      const found = RATIO_PRESETS.find((p) => p.id === preset);
      if (!found) return;
      onChange({
        resolutionW: nextW,
        resolutionH: deriveHeight(nextW, found),
        orientation: found.orientation,
      });
    },
    [preset, onChange],
  );

  return {
    preset,
    isCustom,
    pickPreset,
    changeWidth,
    presets: RATIO_PRESETS,
  } as const;
}
