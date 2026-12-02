import { describe, expect, it } from 'vitest';

import { ALL_PRESET_IDS, getKeyframesForPreset } from '../presets';

function makeEl(): Element {
  return document.createElement('div');
}

describe('presets', () => {
  it('ALL_PRESET_IDS lists exactly 28 unique ids', () => {
    expect(ALL_PRESET_IDS.length).toBe(28);
    const set = new Set(ALL_PRESET_IDS);
    expect(set.size).toBe(28);
    // Sanity: the three buckets we advertise in the UI are all present.
    expect(set.has('fade-in')).toBe(true);
    expect(set.has('fade-out')).toBe(true);
    expect(set.has('pulse')).toBe(true);
    // The expanded emphasis pack.
    expect(set.has('glow')).toBe(true);
    expect(set.has('float')).toBe(true);
    expect(set.has('wiggle')).toBe(true);
    // The premium motion-depth pack.
    expect(set.has('rise-in')).toBe(true);
    expect(set.has('blur-in')).toBe(true);
    expect(set.has('pop-in')).toBe(true);
    expect(set.has('flip-in')).toBe(true);
    expect(set.has('sink-out')).toBe(true);
    expect(set.has('blur-out')).toBe(true);
    expect(set.has('pop-out')).toBe(true);
    expect(set.has('flip-out')).toBe(true);
    expect(set.has('tada')).toBe(true);
  });

  it('fade-in ends at opacity 1 and fade-out ends at opacity 0', () => {
    const el = makeEl();
    const inKf = getKeyframesForPreset('fade-in', el);
    const outKf = getKeyframesForPreset('fade-out', el);
    expect(inKf[0]!.opacity).toBe(0);
    expect(inKf[inKf.length - 1]!.opacity).toBe(1);
    expect(outKf[0]!.opacity).toBe(1);
    expect(outKf[outKf.length - 1]!.opacity).toBe(0);
  });

  it('every entrance preset ends opaque and every exit preset ends transparent', () => {
    const el = makeEl();
    const entrance = [
      'fade-in',
      'slide-in-left',
      'slide-in-right',
      'slide-in-up',
      'slide-in-down',
      'zoom-in',
      'rise-in',
      'blur-in',
      'pop-in',
      'flip-in',
    ] as const;
    const exit = [
      'fade-out',
      'slide-out-left',
      'slide-out-right',
      'slide-out-up',
      'slide-out-down',
      'zoom-out',
      'sink-out',
      'blur-out',
      'pop-out',
      'flip-out',
    ] as const;
    for (const id of entrance) {
      const kf = getKeyframesForPreset(id, el);
      expect(kf[kf.length - 1]!.opacity).toBe(1);
    }
    for (const id of exit) {
      const kf = getKeyframesForPreset(id, el);
      expect(kf[kf.length - 1]!.opacity).toBe(0);
    }
  });

  it('slide-in-left starts translated -100% on X with opacity 0', () => {
    const el = makeEl();
    const kf = getKeyframesForPreset('slide-in-left', el);
    expect(kf[0]).toMatchObject({
      transform: 'translate(-100%, 0)',
      opacity: 0,
    });
    expect(kf[kf.length - 1]).toMatchObject({
      transform: 'translate(0, 0)',
      opacity: 1,
    });
  });

  it('slide-out-down ends translated 100% on Y with opacity 0', () => {
    const el = makeEl();
    const kf = getKeyframesForPreset('slide-out-down', el);
    expect(kf[0]).toMatchObject({
      transform: 'translate(0, 0)',
      opacity: 1,
    });
    expect(kf[kf.length - 1]).toMatchObject({
      transform: 'translate(0, 100%)',
      opacity: 0,
    });
  });

  it('zoom-in ends at scale 1 with opacity 1', () => {
    const el = makeEl();
    const kf = getKeyframesForPreset('zoom-in', el);
    expect(kf[kf.length - 1]).toMatchObject({ transform: 'scale(1)', opacity: 1 });
  });

  it('emphasis presets (pulse, flash) return to their starting visual state', () => {
    const el = makeEl();
    const pulse = getKeyframesForPreset('pulse', el);
    const flash = getKeyframesForPreset('flash', el);
    expect(pulse[0]!.transform).toBe('scale(1)');
    expect(pulse[pulse.length - 1]!.transform).toBe('scale(1)');
    expect(flash[0]!.opacity).toBe(1);
    expect(flash[flash.length - 1]!.opacity).toBe(1);
  });

  it('expanded emphasis pack (glow/float/wiggle) is loop-safe (start == end, no opacity strobe)', () => {
    const el = makeEl();
    const glow = getKeyframesForPreset('glow', el);
    const float = getKeyframesForPreset('float', el);
    const wiggle = getKeyframesForPreset('wiggle', el);
    // glow: pure box-shadow, starts and ends at no shadow (never strobes opacity).
    expect(glow[0]!.boxShadow).toBe(glow[glow.length - 1]!.boxShadow);
    expect(glow.every((k) => k.opacity === undefined)).toBe(true);
    // float + wiggle: transform returns to rest.
    expect(float[0]!.transform).toBe('translateY(0)');
    expect(float[float.length - 1]!.transform).toBe('translateY(0)');
    expect(wiggle[0]!.transform).toBe('rotate(0deg)');
    expect(wiggle[wiggle.length - 1]!.transform).toBe('rotate(0deg)');
  });

  it('shake + bounce use offset-based keyframes with matching start/end transform', () => {
    const el = makeEl();
    const shake = getKeyframesForPreset('shake', el);
    const bounce = getKeyframesForPreset('bounce', el);
    expect(shake[0]!.offset).toBe(0);
    expect(shake[shake.length - 1]!.offset).toBe(1);
    expect(shake[0]!.transform).toBe(shake[shake.length - 1]!.transform);
    expect(bounce[0]!.transform).toBe('translateY(0)');
    expect(bounce[bounce.length - 1]!.transform).toBe('translateY(0)');
  });

  it('premium pack: rise/sink translate, blur filter, pop overshoot, flip pivots centre, tada loops', () => {
    const el = makeEl();

    const rise = getKeyframesForPreset('rise-in', el);
    expect(rise[0]).toMatchObject({ transform: 'translateY(40px)', opacity: 0 });
    expect(rise[rise.length - 1]).toMatchObject({
      transform: 'translateY(0)',
      opacity: 1,
    });

    const sink = getKeyframesForPreset('sink-out', el);
    expect(sink[sink.length - 1]).toMatchObject({
      transform: 'translateY(40px)',
      opacity: 0,
    });

    const blurIn = getKeyframesForPreset('blur-in', el);
    expect(blurIn[0]!.filter).toBe('blur(12px)');
    expect(blurIn[blurIn.length - 1]!.filter).toBe('blur(0px)');
    expect(getKeyframesForPreset('blur-out', el)[1]!.opacity).toBe(0);

    const popIn = getKeyframesForPreset('pop-in', el);
    // Overshoot beat present, offsets monotonic, settles at rest.
    expect(popIn.some((k) => k.transform === 'scale(1.08)')).toBe(true);
    const offs = popIn.map((k) => k.offset as number);
    expect(offs).toEqual([...offs].sort((a, b) => a - b));
    expect(popIn[popIn.length - 1]).toMatchObject({
      transform: 'scale(1)',
      opacity: 1,
    });

    // flip is origin-agnostic (no transformOrigin override) and ends at identity.
    const flipIn = getKeyframesForPreset('flip-in', el);
    expect(flipIn.every((k) => k.transformOrigin === undefined)).toBe(true);
    expect(flipIn[flipIn.length - 1]).toMatchObject({
      transform: 'perspective(800px) rotateX(0deg)',
      opacity: 1,
    });

    // tada is an emphasis beat: starts == ends at rest so it loops cleanly.
    const tada = getKeyframesForPreset('tada', el);
    expect(tada[0]!.transform).toBe('scale(1) rotate(0deg)');
    expect(tada[tada.length - 1]!.transform).toBe('scale(1) rotate(0deg)');
  });
});
