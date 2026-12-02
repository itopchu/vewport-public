import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { computeRoomStatus, type RoomEvent } from '../elements/widgets/room';
import { makeDesign, mountContainer, widget } from './fixtures';

const ev = (startMs: number, endMs: number, title: string): RoomEvent => ({
  startMs,
  endMs,
  title,
});

describe('computeRoomStatus', () => {
  it('reports busy when an event covers now (and the next event)', () => {
    const status = computeRoomStatus(
      [ev(500, 1500, 'Standup'), ev(2000, 3000, 'Review')],
      1000,
    );
    expect(status.busy).toBe(true);
    expect(status.current?.title).toBe('Standup');
    expect(status.next?.title).toBe('Review');
  });

  it('reports free with the next event when nothing covers now', () => {
    const status = computeRoomStatus([ev(2000, 3000, 'Review')], 1000);
    expect(status.busy).toBe(false);
    expect(status.current).toBeNull();
    expect(status.next?.title).toBe('Review');
  });

  it('reports free with no next event when the day is done', () => {
    const status = computeRoomStatus([ev(0, 500, 'Done')], 1000);
    expect(status.busy).toBe(false);
    expect(status.next).toBeNull();
  });

  it('treats the end boundary as free (now === end)', () => {
    const status = computeRoomStatus([ev(500, 1000, 'Just ended')], 1000);
    expect(status.busy).toBe(false);
  });
});

function roomWidget(id: string, overrides: Record<string, unknown> = {}) {
  return widget({
    id,
    elementType: 'widget_room',
    config: {
      kind: 'room',
      bookings:
        'Start,End,Title\n09:00,09:30,Daily Standup\n13:00,14:00,Design Review',
      hasHeader: true,
      roomName: 'Room A',
      freeLabel: 'Available',
      busyLabel: 'In use',
      ...overrides,
    },
  });
}

describe('renderDesignToDOM — Room status widget (inline bookings)', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    host = mountContainer();
    // Fake ONLY Date so the inline HH:MM bookings resolve deterministically
    // without disturbing the renderer's real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    host?.remove();
  });

  it('shows the busy label + current meeting during a booking', () => {
    vi.setSystemTime(new Date(2026, 5, 19, 13, 30, 0)); // 13:30, within 13:00–14:00
    const handle = renderDesignToDOM(
      makeDesign(1920, 1080, [roomWidget('r-1')]),
      host,
    );
    const panel = handle
      .getElementById('r-1')
      ?.querySelector('[data-renderer-type="widget-room"]');
    expect(panel?.getAttribute('data-room-busy')).toBe('1');
    expect(
      panel?.querySelector('[data-renderer-type="widget-room-status"]')
        ?.textContent,
    ).toBe('In use');
    expect(panel?.textContent).toContain('Design Review');
    handle.dispose();
  });

  it('shows the free label + the next meeting between bookings', () => {
    vi.setSystemTime(new Date(2026, 5, 19, 11, 0, 0)); // 11:00, between bookings
    const handle = renderDesignToDOM(
      makeDesign(1920, 1080, [roomWidget('r-2')]),
      host,
    );
    const panel = handle
      .getElementById('r-2')
      ?.querySelector('[data-renderer-type="widget-room"]');
    expect(panel?.getAttribute('data-room-busy')).toBe('0');
    expect(
      panel?.querySelector('[data-renderer-type="widget-room-status"]')
        ?.textContent,
    ).toBe('Available');
    expect(panel?.textContent).toContain('Design Review'); // the next booking
    handle.dispose();
  });
});
