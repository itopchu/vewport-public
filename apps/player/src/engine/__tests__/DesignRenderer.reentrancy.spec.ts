import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import type {
  DesignContentPayload,
  DesignData,
} from '@vewport/shared-types';

/**
 * DesignRenderer re-entrancy guard.
 *
 * `ContentRenderer.setContent` fire-and-forgets `DesignRenderer.apply()`,
 * but a single `swap()` awaits ~650ms of EXIT/fade/ENTRANCE animation. On
 * a live screen, socket `content:updated` bursts (and the trailing
 * `config:updated` resync) call `apply()` again mid-swap. Before the
 * guard, the stale continuation played ENTRANCE/EMPHASIS on a disposed
 * stage and overwrote `emphasisAbort`, orphaning a forever GSAP emphasis
 * loop (a leak on a 24/7 screen) and interleaving double-mounts.
 *
 * These tests force the overlap by hanging `fadeIn` on a controllable
 * deferred and asserting: swaps serialize (never two concurrent mounts),
 * a superseded run schedules no emphasis loop, exactly one live emphasis
 * loop survives, and `dispose()` invalidates an in-flight swap.
 */

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}
function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// --- AnimationRunner mock: fadeIn is deferred-controlled (it is the
// await that opens the overlap window on first mount); everything else
// resolves immediately. ---
const fadeInGates: Array<Deferred<void>> = [];
const killAllSpy = vi.fn();
vi.mock('../AnimationRunner', () => ({
  AnimationRunner: class {
    playDesign = vi.fn(() => Promise.resolve());
    fadeOut = vi.fn(() => Promise.resolve());
    fadeIn = vi.fn(() => {
      const d = deferred<void>();
      fadeInGates.push(d);
      return d.promise;
    });
    killAll = killAllSpy;
  },
}));

// --- renderer mock: each call appends a stage and hands back a handle. ---
interface FakeHandle {
  stage: HTMLElement;
  dispose: Mock;
  update: Mock;
  design: DesignData;
}
const handles: FakeHandle[] = [];
const renderDesignToDOM = vi.fn(
  (design: DesignData, mount: HTMLElement): FakeHandle => {
    const stage = document.createElement('div');
    stage.dataset['scRole'] = 'stage';
    mount.appendChild(stage);
    const h: FakeHandle = {
      stage,
      design,
      dispose: vi.fn(() => stage.parentNode?.removeChild(stage)),
      update: vi.fn(),
    };
    handles.push(h);
    return h;
  },
);
vi.mock('@vewport/renderer', () => ({
  ensureFontsReady: vi.fn(() => Promise.resolve()),
  renderDesignToDOM: (d: DesignData, m: HTMLElement) => renderDesignToDOM(d, m),
}));

// --- emphasis loop mock: record the abort signal per call so the test
// can count *live* (un-aborted) loops — the leak metric. ---
interface EmphasisCall {
  stage: HTMLElement;
  signal: AbortSignal;
}
const emphasisCalls: EmphasisCall[] = [];
vi.mock('@vewport/animation-engine', () => ({
  playEmphasisLoop: (stage: HTMLElement, _a: unknown, signal: AbortSignal) => {
    emphasisCalls.push({ stage, signal });
  },
}));

vi.mock('../../utils/env', () => ({
  env: { apiUrl: 'http://localhost:4000/v1' },
}));
vi.mock('../../utils/storage', () => ({
  getStoredToken: () => 'tok',
}));

import { DesignRenderer } from '../DesignRenderer';

function design(id: string): DesignData {
  // Minimal shape: hasAnyCategory only reads animations.byElementId[*]
  // .{entrance,emphasis[]}; renderer/animation are mocked so specs are
  // never executed — only truthiness/array-length is consulted.
  return {
    id,
    animations: {
      byElementId: {
        el1: { entrance: { preset: 'fadeIn' }, emphasis: [{ preset: 'pulse' }] },
      },
    },
  } as unknown as DesignData;
}
function payload(id: string): DesignContentPayload {
  return { designId: id, design: design(id) } as unknown as DesignContentPayload;
}
const liveEmphasis = (): EmphasisCall[] =>
  emphasisCalls.filter((c) => !c.signal.aborted);
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};
// Drain the serialized apply chain: repeatedly let microtasks run and
// release every fadeIn gate (resolving an already-resolved deferred is a
// no-op) until the queue settles.
const settle = async (): Promise<void> => {
  for (let i = 0; i < 25; i += 1) {
    await flush();
    fadeInGates.forEach((g) => g.resolve());
  }
};

describe('DesignRenderer re-entrancy', () => {
  let mount: HTMLElement;
  let dr: DesignRenderer;

  beforeEach(() => {
    fadeInGates.length = 0;
    handles.length = 0;
    emphasisCalls.length = 0;
    killAllSpy.mockClear();
    renderDesignToDOM.mockClear();
    mount = document.createElement('div');
    dr = new DesignRenderer({ mount });
  });

  afterEach(() => {
    fadeInGates.forEach((g) => g.resolve());
  });

  it('serializes overlapping applies — never two concurrent mounts', async () => {
    const pA = payload('A');
    const pB = payload('B');
    void dr.apply(pA);
    await flush();
    // A is mid-swap, hung on fadeIn. B is requested while A is in flight.
    expect(renderDesignToDOM).toHaveBeenCalledTimes(1);
    void dr.apply(pB);
    await flush();
    // Still only A mounted — B is queued behind A, not interleaved.
    expect(renderDesignToDOM).toHaveBeenCalledTimes(1);

    await settle();

    expect(renderDesignToDOM).toHaveBeenCalledTimes(2);
    expect(handles[0]!.design).toBe(pA.design);
    expect(handles[1]!.design).toBe(pB.design);
    expect(handles[0]!.dispose).toHaveBeenCalledTimes(1); // A torn down
    // Exactly one stage left in the mount (B's).
    expect(mount.querySelectorAll('[data-sc-role="stage"]')).toHaveLength(1);
    expect(mount.contains(handles[1]!.stage)).toBe(true);
  });

  it('a superseded swap schedules no emphasis loop — exactly one survives', async () => {
    void dr.apply(payload('A'));
    await flush();
    void dr.apply(payload('B'));
    await settle();

    // Pre-fix this was 2 (A's orphaned, un-abortable) — the leak.
    expect(emphasisCalls).toHaveLength(1);
    expect(liveEmphasis()).toHaveLength(1);
    expect(liveEmphasis()[0]!.stage).toBe(handles[1]!.stage); // B's
  });

  it('dispose() invalidates an in-flight swap (no late mount / no live loop)', async () => {
    void dr.apply(payload('A'));
    await flush();
    expect(renderDesignToDOM).toHaveBeenCalledTimes(1);

    dr.dispose();
    await settle(); // A's fadeIn resolves *after* dispose

    expect(handles[0]!.dispose).toHaveBeenCalled(); // A cleaned up
    expect(renderDesignToDOM).toHaveBeenCalledTimes(1); // no late remount
    expect(liveEmphasis()).toHaveLength(0); // no leaked loop
    expect(mount.querySelectorAll('[data-sc-role="stage"]')).toHaveLength(0);
  });

  it('same-design re-apply after settle updates in place (no remount)', async () => {
    void dr.apply(payload('A'));
    await settle();
    expect(renderDesignToDOM).toHaveBeenCalledTimes(1);

    void dr.apply(payload('A')); // same id, fully settled
    await settle();
    expect(renderDesignToDOM).toHaveBeenCalledTimes(1); // patched, not remounted
    expect(handles[0]!.update).toHaveBeenCalledTimes(1);
  });
});
