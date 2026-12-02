import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import {
  computeBellState,
  type BellBoundary,
} from '../elements/widgets/bell';
import { makeDesign, mountContainer, widget } from './fixtures';

const DAY_MS = 86_400_000;
const b = (ms: number, label: string): BellBoundary => ({ ms, label });

describe('computeBellState', () => {
  const day = [b(1000, 'P1'), b(2000, 'P2'), b(3000, 'P3')];

  it('reports the current period and the next bell mid-day', () => {
    const s = computeBellState(day, 1500);
    expect(s?.currentLabel).toBe('P1');
    expect(s?.nextLabel).toBe('P2');
    expect(s?.nextMs).toBe(2000);
  });

  it('has no current period before the first bell', () => {
    const s = computeBellState(day, 500);
    expect(s?.currentLabel).toBeNull();
    expect(s?.nextLabel).toBe('P1');
    expect(s?.nextMs).toBe(1000);
  });

  it("rolls over to tomorrow's first bell once the day is done", () => {
    const s = computeBellState(day, 4000);
    expect(s?.currentLabel).toBe('P3'); // last bell of today
    expect(s?.nextLabel).toBe('P1'); // tomorrow
    expect(s?.nextMs).toBe(1000 + DAY_MS);
  });

  it('returns null with no boundaries', () => {
    expect(computeBellState([], 1000)).toBeNull();
  });
});

function bellWidget(id: string, overrides: Record<string, unknown> = {}) {
  return widget({
    id,
    elementType: 'widget_bell',
    config: {
      kind: 'bell',
      schedule: 'Time,Period\n10:00,Period 3\n10:50,Period 4\n14:10,Dismissal',
      hasHeader: true,
      title: 'Bell schedule',
      nowPrefix: 'Now',
      untilPrefix: 'until',
      ...overrides,
    },
  });
}

describe('renderDesignToDOM — Bell countdown widget (inline schedule)', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    host = mountContainer();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    host?.remove();
  });

  it('counts down to the next bell with the current period', () => {
    vi.setSystemTime(new Date(2026, 5, 19, 10, 30, 0)); // 10:30, in Period 3
    const handle = renderDesignToDOM(
      makeDesign(1920, 1080, [bellWidget('b-1')]),
      host,
    );
    const root = handle.getElementById('b-1');
    expect(
      root?.querySelector('[data-bell-field="current"]')?.textContent,
    ).toContain('Period 3');
    expect(
      root?.querySelector('[data-bell-field="next"]')?.textContent,
    ).toContain('Period 4');
    // 10:30 → 10:50 is 20 minutes out.
    expect(
      root?.querySelector('[data-bell-field="value"]')?.textContent,
    ).toBe('20:00');
    handle.dispose();
  });

  it('rolls over to tomorrow after the last bell (hours countdown)', () => {
    vi.setSystemTime(new Date(2026, 5, 19, 23, 0, 0)); // after Dismissal
    const handle = renderDesignToDOM(
      makeDesign(1920, 1080, [bellWidget('b-2')]),
      host,
    );
    const root = handle.getElementById('b-2');
    expect(
      root?.querySelector('[data-bell-field="next"]')?.textContent,
    ).toContain('Period 3'); // tomorrow's first bell (10:00)
    expect(
      root?.querySelector('[data-bell-field="value"]')?.textContent,
    ).toMatch(/^\d+:\d{2}:\d{2}$/);
    handle.dispose();
  });
});
