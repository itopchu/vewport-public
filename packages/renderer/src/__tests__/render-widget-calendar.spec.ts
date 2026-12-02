import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

function feedFixture(events: Array<{
  uid: string;
  summary: string;
  start: string;
  end?: string | null;
  description?: string | null;
  location?: string | null;
}>): unknown {
  return {
    data: {
      events: events.map((e) => ({
        uid: e.uid,
        summary: e.summary,
        description: e.description ?? null,
        start: e.start,
        end: e.end ?? null,
        location: e.location ?? null,
      })),
      fetchedAt: '2026-04-22T19:00:00.000Z',
      sourceUrl: 'https://cal.example.com/public.ics',
    },
  };
}

describe('renderDesignToDOM — calendar widget', () => {
  let host: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () =>
        feedFixture([
          {
            uid: 'ev-1',
            summary: 'Team Standup',
            start: '2099-05-01T09:00:00.000Z',
            end: '2099-05-01T09:30:00.000Z',
            location: 'Remote',
          },
          {
            uid: 'ev-2',
            summary: 'Release Review',
            start: '2099-05-02T14:00:00.000Z',
            end: '2099-05-02T15:00:00.000Z',
          },
        ]),
    });
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    host?.remove();
  });

  it('renders an events list with pill + title + time for each event', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'c-1',
        elementType: 'widget_calendar',
        config: {
          kind: 'calendar',
          icalUrl: 'https://cal.example.com/public.ics',
          upcomingCount: 5,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    await vi.waitFor(() => {
      const rows = handle
        .getElementById('c-1')
        ?.querySelectorAll<HTMLElement>('[data-calendar-field="event"]');
      expect(rows?.length).toBe(2);
    });
    const rows = handle
      .getElementById('c-1')
      ?.querySelectorAll<HTMLElement>('[data-calendar-field="event"]');
    const titles = Array.from(rows ?? []).map(
      (row) =>
        row.querySelector<HTMLElement>('[data-calendar-field="event-title"]')
          ?.textContent,
    );
    expect(titles).toEqual(['Team Standup', 'Release Review']);
    handle.dispose();
  });

  it('renders "No upcoming events" when the API returns zero events', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => feedFixture([]),
    });
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'c-empty',
        elementType: 'widget_calendar',
        config: {
          kind: 'calendar',
          icalUrl: 'https://cal.example.com/public.ics',
          upcomingCount: 5,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    });
    await vi.waitFor(() => {
      const status = handle
        .getElementById('c-empty')
        ?.querySelector<HTMLElement>('[data-calendar-field="status"]');
      expect(status?.textContent).toBe('No upcoming events');
    });
    handle.dispose();
  });

  it('shows "Sign in required" when opts.getAuthHeaders is absent', () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'c-auth',
        elementType: 'widget_calendar',
        config: {
          kind: 'calendar',
          icalUrl: 'https://cal.example.com/public.ics',
          upcomingCount: 5,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    const status = handle
      .getElementById('c-auth')
      ?.querySelector<HTMLElement>('[data-calendar-field="status"]');
    expect(status?.textContent).toBe('Sign in required');
    expect(fetchSpy).not.toHaveBeenCalled();
    handle.dispose();
  });

  it('passes auth headers + count param in the outgoing request', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'c-req',
        elementType: 'widget_calendar',
        config: {
          kind: 'calendar',
          icalUrl: 'https://cal.example.com/public.ics',
          upcomingCount: 8,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer cal-token' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const url = fetchSpy.mock.calls[0]?.[0] as string;
    expect(url).toContain('/v1/widgets/data/calendar');
    expect(url).toContain('count=8');
    expect(url).toContain(encodeURIComponent('https://cal.example.com/public.ics'));
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)?.Authorization).toBe('Bearer cal-token');
    handle.dispose();
  });

  it('clears the poll interval on dispose', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'c-clean',
        elementType: 'widget_calendar',
        config: {
          kind: 'calendar',
          icalUrl: 'https://cal.example.com/public.ics',
          upcomingCount: 5,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    handle.dispose();
    const callsAtDispose = fetchSpy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000 + 100);
    expect(fetchSpy.mock.calls.length).toBe(callsAtDispose);
  });

  it('polls every 15 minutes for fresh events', async () => {
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'c-poll',
        elementType: 'widget_calendar',
        config: {
          kind: 'calendar',
          icalUrl: 'https://cal.example.com/public.ics',
          upcomingCount: 5,
        },
      }),
    ]);
    const handle = renderDesignToDOM(design, host, {
      getAuthHeaders: () => ({ Authorization: 'Bearer test' }),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000 + 10);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    handle.dispose();
  });
});
