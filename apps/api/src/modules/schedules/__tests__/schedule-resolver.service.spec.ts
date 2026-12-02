import {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
  type ScheduleCandidate,
} from '@vewport/shared-types';
import { ScheduleResolverService } from '../schedule-resolver.service';

/**
 * Day-parting is evaluated in the TENANT's IANA zone, never the host clock —
 * so every instant below is an explicit UTC instant (`…Z`) and every call
 * names the zone it is asserting. Bare `new Date('…T10:30:00')` literals parse
 * in the *runner's* local zone, which silently re-dates the instant on any
 * non-UTC machine; that is what made this suite pass only under `TZ=UTC`.
 */
const UTC = 'UTC';

it('resolves fully tied schedules by ascending ID independently of input order', () => {
  const service = new ScheduleResolverService();
  const now = new Date('2026-04-23T10:30:00Z');
  const lower = baseCandidate({ id: '11111111-1111-4111-8111-111111111111' });
  const higher = baseCandidate({ id: '22222222-2222-4222-8222-222222222222' });
  expect(service.resolveActive([higher, lower], now, UTC).winning?.id).toBe(lower.id);
  expect(service.resolveActive([lower, higher], now, UTC).winning?.id).toBe(lower.id);
});

function baseCandidate(overrides: Partial<ScheduleCandidate> = {}): ScheduleCandidate {
  return {
    id: 'test-id',
    targetType: ScheduleTargetType.SCREEN,
    recurrence: ScheduleRecurrence.ALWAYS,
    priority: 50,
    startsAt: null,
    endsAt: null,
    startTimeOfDay: null,
    endTimeOfDay: null,
    daysOfWeek: [],
    monthlyDayOfMonth: null,
    monthlyLastDayOfMonth: false,
    timezone: null,
    contentType: ScheduleContentType.PLAYLIST,
    contentId: 'content-id',
    ...overrides,
  };
}

describe('ScheduleResolverService.isActive', () => {
  const service = new ScheduleResolverService();
  const now = new Date('2026-04-23T10:30:00.000Z');

  it('ALWAYS with no window is always active', () => {
    const c = baseCandidate({ recurrence: ScheduleRecurrence.ALWAYS });
    expect(service.isActive(c, now)).toBe(true);
  });

  it('ALWAYS respects startsAt/endsAt bounds', () => {
    const early = baseCandidate({
      recurrence: ScheduleRecurrence.ALWAYS,
      startsAt: '2026-04-23T11:00:00.000Z',
    });
    expect(service.isActive(early, now)).toBe(false);
    const past = baseCandidate({
      recurrence: ScheduleRecurrence.ALWAYS,
      endsAt: '2026-04-23T10:00:00.000Z',
    });
    expect(service.isActive(past, now)).toBe(false);
  });

  it('ONCE requires startsAt AND endsAt', () => {
    const missing = baseCandidate({ recurrence: ScheduleRecurrence.ONCE });
    expect(service.isActive(missing, now)).toBe(false);
  });

  it('ONCE is active inside the window, inactive outside', () => {
    const inside = baseCandidate({
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: '2026-04-23T10:00:00.000Z',
      endsAt: '2026-04-23T11:00:00.000Z',
    });
    expect(service.isActive(inside, now)).toBe(true);
    const before = baseCandidate({
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: '2026-04-23T11:00:00.000Z',
      endsAt: '2026-04-23T12:00:00.000Z',
    });
    expect(service.isActive(before, now)).toBe(false);
    const after = baseCandidate({
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: '2026-04-23T09:00:00.000Z',
      endsAt: '2026-04-23T10:00:00.000Z',
    });
    expect(service.isActive(after, now)).toBe(false);
  });

  it('DAILY is active within its time-of-day window', () => {
    const at1030 = new Date('2026-04-23T10:30:00.000Z');
    const inside = baseCandidate({
      recurrence: ScheduleRecurrence.DAILY,
      startTimeOfDay: '09:00',
      endTimeOfDay: '17:00',
    });
    expect(service.isActive(inside, at1030, UTC)).toBe(true);
    const outside = baseCandidate({
      recurrence: ScheduleRecurrence.DAILY,
      startTimeOfDay: '19:00',
      endTimeOfDay: '23:00',
    });
    expect(service.isActive(outside, at1030, UTC)).toBe(false);
  });

  it('DAILY with null time-of-day is active all day', () => {
    const c = baseCandidate({ recurrence: ScheduleRecurrence.DAILY });
    expect(service.isActive(c, new Date('2026-04-23T04:00:00.000Z'), UTC)).toBe(true);
  });

  it('DAILY handles overnight windows (start > end)', () => {
    const c = baseCandidate({
      recurrence: ScheduleRecurrence.DAILY,
      startTimeOfDay: '22:00',
      endTimeOfDay: '06:00',
    });
    // 10:30 tenant-local is outside the 22-06 window.
    expect(service.isActive(c, new Date('2026-04-23T10:30:00.000Z'), UTC)).toBe(false);
    // 23:00 tenant-local is inside the 22-06 overnight window.
    expect(service.isActive(c, new Date('2026-04-23T23:00:00.000Z'), UTC)).toBe(true);
    // 05:00 tenant-local is inside too.
    expect(service.isActive(c, new Date('2026-04-23T05:00:00.000Z'), UTC)).toBe(true);
  });

  it('WEEKLY needs a matching day AND time-of-day window', () => {
    // 2026-04-23 is a Thursday (ISO day 4).
    const thursday = new Date('2026-04-23T10:30:00.000Z');
    const matches = baseCandidate({
      recurrence: ScheduleRecurrence.WEEKLY,
      daysOfWeek: [1, 2, 3, 4, 5],
      startTimeOfDay: '09:00',
      endTimeOfDay: '17:00',
    });
    expect(service.isActive(matches, thursday, UTC)).toBe(true);
    const weekendOnly = baseCandidate({
      recurrence: ScheduleRecurrence.WEEKLY,
      daysOfWeek: [6, 7],
    });
    expect(service.isActive(weekendOnly, thursday, UTC)).toBe(false);
  });

  it('WEEKLY with empty daysOfWeek is inactive (validation should prevent this in prod)', () => {
    const c = baseCandidate({
      recurrence: ScheduleRecurrence.WEEKLY,
      daysOfWeek: [],
    });
    expect(service.isActive(c, new Date('2026-04-23T10:30:00.000Z'), UTC)).toBe(false);
  });

  it('MONTHLY requires monthlyDayOfMonth to match and time window', () => {
    const twentyThird = new Date('2026-04-23T10:30:00.000Z');
    const matches = baseCandidate({
      recurrence: ScheduleRecurrence.MONTHLY,
      monthlyDayOfMonth: 23,
      startTimeOfDay: '09:00',
      endTimeOfDay: '17:00',
    });
    expect(service.isActive(matches, twentyThird, UTC)).toBe(true);
    const wrongDay = baseCandidate({
      recurrence: ScheduleRecurrence.MONTHLY,
      monthlyDayOfMonth: 15,
    });
    expect(service.isActive(wrongDay, twentyThird, UTC)).toBe(false);
  });
});

describe('ScheduleResolverService.resolveActive — priority rules', () => {
  const service = new ScheduleResolverService();
  const now = new Date('2026-04-23T10:30:00.000Z');

  it('returns null when no candidates are active', () => {
    const result = service.resolveActive([], now);
    expect(result.winning).toBeNull();
  });

  it('SCREEN-targeted beats SCREEN_GROUP-targeted even when group has higher numeric priority', () => {
    const group = baseCandidate({
      id: 'group',
      targetType: ScheduleTargetType.SCREEN_GROUP,
      priority: 99,
    });
    const screen = baseCandidate({
      id: 'screen',
      targetType: ScheduleTargetType.SCREEN,
      priority: 1,
    });
    const result = service.resolveActive([group, screen], now);
    expect(result.winning?.id).toBe('screen');
  });

  it('within target, ONCE beats DAILY beats WEEKLY beats MONTHLY beats ALWAYS', () => {
    const always = baseCandidate({
      id: 'always',
      recurrence: ScheduleRecurrence.ALWAYS,
      priority: 99,
    });
    const once = baseCandidate({
      id: 'once',
      recurrence: ScheduleRecurrence.ONCE,
      priority: 1,
      startsAt: '2026-04-23T10:00:00.000Z',
      endsAt: '2026-04-23T11:00:00.000Z',
    });
    const result = service.resolveActive([always, once], now);
    expect(result.winning?.id).toBe('once');
  });

  it('within recurrence, higher numeric priority wins', () => {
    const low = baseCandidate({
      id: 'low',
      recurrence: ScheduleRecurrence.ALWAYS,
      priority: 10,
    });
    const high = baseCandidate({
      id: 'high',
      recurrence: ScheduleRecurrence.ALWAYS,
      priority: 90,
    });
    const result = service.resolveActive([low, high], now);
    expect(result.winning?.id).toBe('high');
  });

  it('within tie, later startsAt wins', () => {
    const earlier = baseCandidate({
      id: 'earlier',
      recurrence: ScheduleRecurrence.ALWAYS,
      priority: 50,
      startsAt: '2026-04-22T00:00:00.000Z',
    });
    const later = baseCandidate({
      id: 'later',
      recurrence: ScheduleRecurrence.ALWAYS,
      priority: 50,
      startsAt: '2026-04-23T00:00:00.000Z',
    });
    const result = service.resolveActive([earlier, later], now);
    expect(result.winning?.id).toBe('later');
  });

  it('computes nextBoundaryAt as the soonest upcoming change', () => {
    const active = baseCandidate({
      id: 'active',
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: '2026-04-23T10:00:00.000Z',
      endsAt: '2026-04-23T11:00:00.000Z',
    });
    const upcoming = baseCandidate({
      id: 'upcoming',
      recurrence: ScheduleRecurrence.ONCE,
      startsAt: '2026-04-23T12:00:00.000Z',
      endsAt: '2026-04-23T13:00:00.000Z',
    });
    const result = service.resolveActive([active, upcoming], now);
    expect(result.winning?.id).toBe('active');
    // Earliest boundary is the 11:00 end of the active candidate.
    expect(result.nextBoundaryAt?.toISOString()).toBe('2026-04-23T11:00:00.000Z');
  });
});

describe('ScheduleResolverService — MONTHLY last-day-of-month (LDOM)', () => {
  const service = new ScheduleResolverService();

  it('LDOM active on 2025-02-28 (non-leap year)', () => {
    // 2025 is a non-leap year, Feb LDOM = 28.
    const feb28 = new Date('2025-02-28T10:00:00.000Z');
    const ldom = baseCandidate({
      recurrence: ScheduleRecurrence.MONTHLY,
      monthlyLastDayOfMonth: true,
    });
    expect(service.isActive(ldom, feb28, UTC)).toBe(true);
    // Feb 27 of the same year should NOT match — it is not the LDOM.
    const feb27 = new Date('2025-02-27T10:00:00.000Z');
    expect(service.isActive(ldom, feb27, UTC)).toBe(false);
  });

  it('LDOM active on 2024-02-29 (leap year Feb 29)', () => {
    // 2024 is a leap year, Feb LDOM = 29.
    const feb29Leap = new Date('2024-02-29T10:00:00.000Z');
    const ldom = baseCandidate({
      recurrence: ScheduleRecurrence.MONTHLY,
      monthlyLastDayOfMonth: true,
    });
    expect(service.isActive(ldom, feb29Leap, UTC)).toBe(true);
    // Feb 28 2024 should NOT match — LDOM is 29 in a leap year.
    const feb28Leap = new Date('2024-02-28T10:00:00.000Z');
    expect(service.isActive(ldom, feb28Leap, UTC)).toBe(false);
  });

  it('LDOM inactive on 2024-06-29 (June LDOM is 30)', () => {
    const june29 = new Date('2024-06-29T10:00:00.000Z');
    const ldom = baseCandidate({
      recurrence: ScheduleRecurrence.MONTHLY,
      monthlyLastDayOfMonth: true,
    });
    expect(service.isActive(ldom, june29, UTC)).toBe(false);
    // June 30 IS the LDOM — active.
    const june30 = new Date('2024-06-30T10:00:00.000Z');
    expect(service.isActive(ldom, june30, UTC)).toBe(true);
  });

  it('LDOM is decided in the tenant zone, not the host clock', () => {
    // 2025-03-01T00:30Z is the 1st in UTC but still 19:30 on Feb 28 —
    // February's LDOM — in America/New_York (EST, -5).
    const instant = new Date('2025-03-01T00:30:00.000Z');
    const ldom = baseCandidate({
      recurrence: ScheduleRecurrence.MONTHLY,
      monthlyLastDayOfMonth: true,
    });
    expect(service.isActive(ldom, instant, UTC)).toBe(false);
    expect(service.isActive(ldom, instant, 'America/New_York')).toBe(true);
  });

  it('nextBoundaryAt returns next month LDOM when today is already past LDOM', () => {
    // 2025-04-30 at 23:00 — April LDOM is 30, so "today's LDOM firing"
    // already happened (LDOM+startTimeOfDay default = midnight). Next
    // boundary should be 2025-05-31 00:00 (May LDOM).
    const now = new Date('2025-04-30T23:00:00.000Z');
    const ldom = baseCandidate({
      id: 'ldom',
      recurrence: ScheduleRecurrence.MONTHLY,
      monthlyLastDayOfMonth: true,
    });
    const result = service.resolveActive([ldom], now, UTC);
    expect(result.nextBoundaryAt?.toISOString()).toBe('2025-05-31T00:00:00.000Z');
  });
});

describe('ScheduleResolverService — IANA timezone day-parting (P0)', () => {
  const service = new ScheduleResolverService();

  it('DAILY window is evaluated in the org default timezone, not server UTC', () => {
    // 07:30Z. In UTC that is 07:30 (before the 09:00 window opens), but in
    // Europe/Amsterdam (CEST, +2 in April) it is 09:30 — inside 09:00..17:00.
    const instant = new Date('2026-04-23T07:30:00.000Z');
    const office = baseCandidate({
      recurrence: ScheduleRecurrence.DAILY,
      startTimeOfDay: '09:00',
      endTimeOfDay: '17:00',
    });
    // Server-UTC interpretation: 07:30 is OUTSIDE the window.
    expect(service.isActive(office, instant, 'UTC')).toBe(false);
    // Amsterdam interpretation: 09:30 local is INSIDE the window.
    expect(service.isActive(office, instant, 'Europe/Amsterdam')).toBe(true);
  });

  it('per-schedule timezone override wins over the default zone', () => {
    // 22:30Z = 18:30 in America/New_York (EDT = UTC-4 in April), inside the
    // 09:00..19:00 local window. In UTC, 22:30 is outside it.
    const instant = new Date('2026-04-23T22:30:00.000Z');
    const office = baseCandidate({
      recurrence: ScheduleRecurrence.DAILY,
      startTimeOfDay: '09:00',
      endTimeOfDay: '19:00',
      timezone: 'America/New_York',
    });
    // Sanity: with no override, the UTC default puts 22:30 outside the window.
    expect(service.isActive({ ...office, timezone: null }, instant, 'UTC')).toBe(false);
    // With the New York override, the default zone (UTC) must be ignored.
    expect(service.isActive(office, instant, 'UTC')).toBe(true);
  });

  it('WEEKLY day-of-week is computed in the tenant zone (date can roll over midnight)', () => {
    // 2026-04-24T01:30Z is a Friday in UTC, but 21:30 on THURSDAY in
    // America/New_York. A Thursday-only schedule must match in NY, not UTC.
    const instant = new Date('2026-04-24T01:30:00.000Z');
    const thursdayOnly = baseCandidate({
      recurrence: ScheduleRecurrence.WEEKLY,
      daysOfWeek: [4], // Thursday
      startTimeOfDay: '09:00',
      endTimeOfDay: '23:00',
    });
    expect(service.isActive(thursdayOnly, instant, 'UTC')).toBe(false);
    expect(service.isActive(thursdayOnly, instant, 'America/New_York')).toBe(true);
  });

  it('resolveActive threads the org default zone into the active set', () => {
    const instant = new Date('2026-04-23T07:30:00.000Z');
    const office = baseCandidate({
      id: 'office',
      recurrence: ScheduleRecurrence.DAILY,
      startTimeOfDay: '09:00',
      endTimeOfDay: '17:00',
    });
    expect(service.resolveActive([office], instant, 'UTC').winning).toBeNull();
    expect(service.resolveActive([office], instant, 'Europe/Amsterdam').winning?.id).toBe('office');
  });

  it('an unknown / malformed timezone falls back to UTC rather than throwing', () => {
    const instant = new Date('2026-04-23T10:30:00.000Z');
    const office = baseCandidate({
      recurrence: ScheduleRecurrence.DAILY,
      startTimeOfDay: '09:00',
      endTimeOfDay: '17:00',
      timezone: 'Not/AZone',
    });
    // 10:30Z is inside 09-17 when the bad zone collapses to UTC.
    expect(() => service.isActive(office, instant, 'Mars/Phobos')).not.toThrow();
    expect(service.isActive(office, instant, 'Mars/Phobos')).toBe(true);
  });

  it('nextBoundaryAt anchors the window to the tenant local day', () => {
    // 2026-04-23T20:00Z. Amsterdam (+2) local time is 22:00. A 09:00..17:00
    // window already closed locally, so the next boundary is tomorrow's
    // 09:00 Amsterdam = 2026-04-24T07:00Z.
    const instant = new Date('2026-04-23T20:00:00.000Z');
    const office = baseCandidate({
      id: 'office',
      recurrence: ScheduleRecurrence.DAILY,
      startTimeOfDay: '09:00',
      endTimeOfDay: '17:00',
    });
    const result = service.resolveActive([office], instant, 'Europe/Amsterdam');
    expect(result.nextBoundaryAt?.toISOString()).toBe('2026-04-24T07:00:00.000Z');
  });
});
