import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('renderDesignToDOM — clock widget', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-22T15:30:45Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    host?.remove();
  });

  it('renders time + date and advances every second', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'clock-1',
        elementType: 'widget_clock',
        config: {
          timeFormat: '24h',
          showSeconds: true,
          showDate: true,
          timezone: 'UTC',
        },
        left: 40,
        top: 40,
        width: 400,
        height: 120,
      }),
    ]);

    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('clock-1');
    expect(el).not.toBeNull();
    expect(el?.dataset.rendererType).toBe('widget');
    expect(el?.dataset.widgetType).toBe('widget_clock');

    const timeEl = el?.querySelector('[data-clock-field="time"]');
    const dateEl = el?.querySelector('[data-clock-field="date"]');
    expect(timeEl?.textContent).toMatch(/15:30:45/);
    expect(dateEl?.textContent).toMatch(/Apr/);

    vi.advanceTimersByTime(2000);
    expect(timeEl?.textContent).toMatch(/15:30:47/);

    handle.dispose();
  });

  it('honours 12h / no-seconds format', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'clock-2',
        elementType: 'widget_clock',
        config: {
          timeFormat: '12h',
          showSeconds: false,
          showDate: false,
          timezone: 'UTC',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('clock-2');
    const timeEl = el?.querySelector('[data-clock-field="time"]');
    expect(timeEl?.textContent).toMatch(/(AM|PM|am|pm)/);
    expect(timeEl?.textContent?.match(/:\d\d/g)?.length ?? 0).toBe(1);
    const dateEl = el?.querySelector<HTMLElement>('[data-clock-field="date"]');
    expect(dateEl?.style.display).toBe('none');
    handle.dispose();
  });

  it('dispose clears the tick interval', () => {
    host = mountContainer();
    const clearSpy = vi.spyOn(window, 'clearInterval');
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'clock-3',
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
    expect(handle.getElementById('clock-3')).not.toBeNull();
    const before = clearSpy.mock.calls.length;
    handle.dispose();
    expect(clearSpy.mock.calls.length).toBeGreaterThan(before);
    clearSpy.mockRestore();
  });
});
