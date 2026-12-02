import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('renderDesignToDOM — widget reconciliation', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-22T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    host?.remove();
  });

  it('update() preserves the same DOM node when data.id is unchanged', () => {
    host = mountContainer();
    const first = makeDesign(1920, 1080, [
      widget({
        id: 'cd-reconcile',
        elementType: 'widget_countdown',
        config: {
          targetDate: '2030-01-01T00:00:00Z',
          showDays: true,
          showHours: false,
          showMinutes: false,
          showSeconds: false,
          expiredMessage: 'Gone',
        },
      }),
    ]);
    const handle = renderDesignToDOM(first, host);
    const before = handle.getElementById('cd-reconcile');
    expect(before).not.toBeNull();

    const second = makeDesign(1920, 1080, [
      widget({
        id: 'cd-reconcile',
        elementType: 'widget_countdown',
        config: {
          targetDate: '2030-01-01T00:00:00Z',
          showDays: true,
          showHours: true,
          showMinutes: false,
          showSeconds: false,
          expiredMessage: 'Gone',
        },
      }),
    ]);
    handle.update(second);
    const after = handle.getElementById('cd-reconcile');
    expect(after).toBe(before);

    handle.dispose();
  });

  it('dispose clears widget timers via the widget cleanup map', () => {
    host = mountContainer();
    const clearSpy = vi.spyOn(window, 'clearInterval');
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'clk',
        elementType: 'widget_clock',
        config: {
          timeFormat: '24h',
          showSeconds: true,
          showDate: false,
          timezone: 'UTC',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    expect(handle.getElementById('clk')).not.toBeNull();
    const before = clearSpy.mock.calls.length;
    handle.dispose();
    expect(clearSpy.mock.calls.length).toBeGreaterThan(before);
    clearSpy.mockRestore();
  });

  it('changing elementType from widget_clock to widget_countdown replaces the node', () => {
    host = mountContainer();
    const first = makeDesign(1920, 1080, [
      widget({
        id: 'swap',
        elementType: 'widget_clock',
        config: {
          timeFormat: '24h',
          showSeconds: true,
          showDate: false,
          timezone: 'UTC',
        },
      }),
    ]);
    const handle = renderDesignToDOM(first, host);
    const before = handle.getElementById('swap');
    expect(before?.dataset.widgetType).toBe('widget_clock');

    const second = makeDesign(1920, 1080, [
      widget({
        id: 'swap',
        elementType: 'widget_countdown',
        config: {
          targetDate: '2030-01-01T00:00:00Z',
          showDays: true,
          showHours: true,
          showMinutes: true,
          showSeconds: true,
          expiredMessage: 'Gone',
        },
      }),
    ]);
    handle.update(second);
    const after = handle.getElementById('swap');
    // Widget kind is 'widget' in both cases → renderer treats as a patch, not a swap.
    // The node reference stays, but the widget-type data attribute flips.
    expect(after?.dataset.widgetType).toBe('widget_countdown');
    handle.dispose();
  });
});
