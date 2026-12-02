/**
 * Unit tests for the new Session 6.4 lanes (color, filterBlur, shadow)
 * and the helpers `buildFilterString`, `parseFilterBlur`,
 * `buildShadowString`, `parseShadowString`. Pure function tests — no
 * React / no DOM.
 */

import { describe, expect, it } from 'vitest';
import type { CustomKeyframe } from '@vewport/shared-types';
import {
  LANE_META,
  buildFilterString,
  buildShadowString,
  extractLaneValue,
  parseFilterBlur,
  parseShadowString,
  setLaneValue,
  type ShadowValue,
} from '../utils';

function emptyKeyframe(): CustomKeyframe {
  return { time: 0, properties: {} };
}

describe('LANE_META — kinds', () => {
  it('numeric lanes (opacity + transforms + filterBlur) have kind="number"', () => {
    expect(LANE_META.opacity.kind).toBe('number');
    expect(LANE_META.translateX.kind).toBe('number');
    expect(LANE_META.translateY.kind).toBe('number');
    expect(LANE_META.rotate.kind).toBe('number');
    expect(LANE_META.scale.kind).toBe('number');
    expect(LANE_META.filterBlur.kind).toBe('number');
  });

  it('color lane has kind="color" with a CSS-color default', () => {
    expect(LANE_META.color.kind).toBe('color');
    if (LANE_META.color.kind === 'color') {
      expect(LANE_META.color.defaultValue).toBe('#000000');
    }
  });

  it('shadow lane has kind="shadow" with a ShadowValue default', () => {
    expect(LANE_META.shadow.kind).toBe('shadow');
    if (LANE_META.shadow.kind === 'shadow') {
      expect(LANE_META.shadow.defaultValue).toEqual({
        y: 0,
        blur: 0,
        color: 'rgba(0,0,0,0.5)',
      });
    }
  });
});

describe('buildFilterString / parseFilterBlur', () => {
  it('buildFilterString returns empty string for zero blur', () => {
    expect(buildFilterString({ blur: 0 })).toBe('');
  });

  it('buildFilterString emits a single blur() segment for positive values', () => {
    expect(buildFilterString({ blur: 5 })).toBe('blur(5px)');
    expect(buildFilterString({ blur: 2.5 })).toBe('blur(2.5px)');
  });

  it('parseFilterBlur extracts the blur radius', () => {
    expect(parseFilterBlur('blur(4px)')).toBe(4);
    expect(parseFilterBlur('blur(12.5px)')).toBe(12.5);
  });

  it('parseFilterBlur returns 0 for empty/undefined/mismatched input', () => {
    expect(parseFilterBlur(undefined)).toBe(0);
    expect(parseFilterBlur('')).toBe(0);
    expect(parseFilterBlur('saturate(2)')).toBe(0);
  });
});

describe('buildShadowString / parseShadowString', () => {
  it('buildShadowString composes the 3-segment boxShadow', () => {
    expect(
      buildShadowString({ y: 4, blur: 8, color: 'rgba(0,0,0,0.5)' }),
    ).toBe('0 4px 8px rgba(0,0,0,0.5)');
  });

  it('parseShadowString round-trips a built string', () => {
    const value: ShadowValue = { y: 6, blur: 12, color: 'rgba(0,0,0,0.7)' };
    const css = buildShadowString(value);
    expect(parseShadowString(css)).toEqual(value);
  });

  it('parseShadowString accepts negative Y offsets', () => {
    expect(parseShadowString('0 -4px 8px #333')).toEqual({
      y: -4,
      blur: 8,
      color: '#333',
    });
  });

  it('parseShadowString falls back to default on missing/invalid input', () => {
    const fallback: ShadowValue = { y: 0, blur: 0, color: 'rgba(0,0,0,0.5)' };
    expect(parseShadowString(undefined)).toEqual(fallback);
    expect(parseShadowString('')).toEqual(fallback);
    expect(parseShadowString('not a shadow')).toEqual(fallback);
  });
});

describe('setLaneValue — new lanes dispatch', () => {
  it('writes properties.filter for filterBlur', () => {
    const kf = setLaneValue(emptyKeyframe(), 'filterBlur', 5);
    expect(kf.properties.filter).toBe('blur(5px)');
  });

  it('filterBlur = 0 removes the filter property', () => {
    const seeded: CustomKeyframe = {
      time: 0,
      properties: { filter: 'blur(5px)' },
    };
    const kf = setLaneValue(seeded, 'filterBlur', 0);
    expect('filter' in kf.properties).toBe(false);
  });

  it('writes properties.backgroundColor for color', () => {
    const kf = setLaneValue(emptyKeyframe(), 'color', '#ff0000');
    expect(kf.properties.backgroundColor).toBe('#ff0000');
  });

  it('writes properties.boxShadow for shadow composite', () => {
    const kf = setLaneValue(emptyKeyframe(), 'shadow', {
      y: 4,
      blur: 8,
      color: 'rgba(0,0,0,0.5)',
    });
    expect(kf.properties.boxShadow).toBe('0 4px 8px rgba(0,0,0,0.5)');
  });

  it('preserves existing easing on the keyframe when editing a value', () => {
    const seeded: CustomKeyframe = {
      time: 0.25,
      properties: {},
      easing: 'ease-out',
    };
    const kf = setLaneValue(seeded, 'color', '#abcdef');
    expect(kf.easing).toBe('ease-out');
    expect(kf.time).toBe(0.25);
  });

  it('returns the keyframe unchanged when value type mismatches the lane kind', () => {
    const seeded: CustomKeyframe = { time: 0, properties: { opacity: 1 } };
    // Passing a string to a numeric lane is a defensive no-op.
    const kf = setLaneValue(seeded, 'opacity', 'red' as unknown as number);
    expect(kf).toBe(seeded);
  });
});

describe('extractLaneValue — new lanes round-trip', () => {
  it('round-trips a filter string', () => {
    const kf = setLaneValue(emptyKeyframe(), 'filterBlur', 7.5);
    expect(extractLaneValue(kf, 'filterBlur')).toBe(7.5);
  });

  it('round-trips a color string', () => {
    const kf = setLaneValue(emptyKeyframe(), 'color', '#123456');
    expect(extractLaneValue(kf, 'color')).toBe('#123456');
  });

  it('round-trips a shadow composite', () => {
    const value: ShadowValue = { y: 3, blur: 6, color: '#abc' };
    const kf = setLaneValue(emptyKeyframe(), 'shadow', value);
    expect(extractLaneValue(kf, 'shadow')).toEqual(value);
  });

  it('returns lane default when the CSS property is absent', () => {
    const kf = emptyKeyframe();
    expect(extractLaneValue(kf, 'filterBlur')).toBe(0);
    expect(extractLaneValue(kf, 'color')).toBe('#000000');
    expect(extractLaneValue(kf, 'shadow')).toEqual({
      y: 0,
      blur: 0,
      color: 'rgba(0,0,0,0.5)',
    });
  });
});
