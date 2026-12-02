import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('renderDesignToDOM — countdown widget', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-22T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    host?.remove();
  });

  it('ticks once per second and formats days/hours/minutes/seconds', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'cd-1',
        elementType: 'widget_countdown',
        config: {
          targetDate: '2026-04-23T10:00:05.000Z',
          showDays: true,
          showHours: true,
          showMinutes: true,
          showSeconds: true,
          expiredMessage: 'Gone',
          label: 'In',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const el = handle.getElementById('cd-1');
    const valueEl = el?.querySelector<HTMLElement>('[data-countdown-field="value"]');
    expect(valueEl?.textContent).toBe('1d 00h 00m 05s');

    vi.advanceTimersByTime(2000);
    expect(valueEl?.textContent).toBe('1d 00h 00m 03s');

    handle.dispose();
  });

  it('renders expiredMessage when targetDate has passed', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'cd-2',
        elementType: 'widget_countdown',
        config: {
          targetDate: '2020-01-01T00:00:00Z',
          showDays: true,
          showHours: true,
          showMinutes: true,
          showSeconds: true,
          expiredMessage: 'Expired!',
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const valueEl = handle
      .getElementById('cd-2')
      ?.querySelector<HTMLElement>('[data-countdown-field="value"]');
    expect(valueEl?.textContent).toBe('Expired!');
    expect(valueEl?.dataset.expired).toBe('1');
    handle.dispose();
  });
});
