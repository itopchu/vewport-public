import { BadRequestException } from '@nestjs/common';
import { ScheduleRecurrence } from '@vewport/shared-types';
import { ScheduleIcalService } from '../schedule-ical.service';
import type { Schedule } from '../entities/schedule.entity';

function wrap(vevent: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    vevent,
    'END:VCALENDAR',
  ].join('\r\n');
}

function vevent(rrule: string | null, dtstart: string, dtend?: string, summary = 'Test'): string {
  const lines = [
    'BEGIN:VEVENT',
    'UID:test@vewport',
    'DTSTAMP:20260101T000000Z',
    'DTSTART:' + dtstart,
  ];
  if (dtend) lines.push('DTEND:' + dtend);
  lines.push('SUMMARY:' + summary);
  if (rrule) lines.push('RRULE:' + rrule);
  lines.push('END:VEVENT');
  return lines.join('\r\n');
}

describe('ScheduleIcalService.importFromIcs', () => {
  const service = new ScheduleIcalService();

  it('parses FREQ=DAILY into recurrence=DAILY', () => {
    const ics = wrap(vevent('FREQ=DAILY', '20260101T090000Z', '20260101T170000Z'));
    const { drafts } = service.importFromIcs(ics);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.recurrence).toBe(ScheduleRecurrence.DAILY);
  });

  it('parses FREQ=WEEKLY;BYDAY=MO,WE,FR into daysOfWeek=[1,3,5]', () => {
    const ics = wrap(vevent('FREQ=WEEKLY;BYDAY=MO,WE,FR', '20260105T090000Z', '20260105T100000Z'));
    const { drafts } = service.importFromIcs(ics);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.recurrence).toBe(ScheduleRecurrence.WEEKLY);
    expect(drafts[0]!.daysOfWeek).toEqual([1, 3, 5]);
  });

  it('accepts FREQ=WEEKLY;BYDAY=…;UNTIL=… (bounded weekly, as Google/Outlook emit)', () => {
    const ics = wrap(
      vevent(
        'FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261231T000000Z',
        '20260105T090000Z',
        '20260105T100000Z',
      ),
    );
    const { drafts, skipped } = service.importFromIcs(ics);
    expect(skipped).toHaveLength(0);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.recurrence).toBe(ScheduleRecurrence.WEEKLY);
    expect(drafts[0]!.daysOfWeek).toEqual([1, 3, 5]);
  });

  it('accepts FREQ=DAILY;COUNT=10 (bounded daily)', () => {
    const ics = wrap(vevent('FREQ=DAILY;COUNT=10', '20260101T090000Z', '20260101T170000Z'));
    const { drafts, skipped } = service.importFromIcs(ics);
    expect(skipped).toHaveLength(0);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.recurrence).toBe(ScheduleRecurrence.DAILY);
  });

  it('parses FREQ=MONTHLY;BYMONTHDAY=15 into monthlyDayOfMonth=15, LDOM=false', () => {
    const ics = wrap(vevent('FREQ=MONTHLY;BYMONTHDAY=15', '20260115T090000Z', '20260115T100000Z'));
    const { drafts } = service.importFromIcs(ics);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.recurrence).toBe(ScheduleRecurrence.MONTHLY);
    expect(drafts[0]!.monthlyDayOfMonth).toBe(15);
    expect(drafts[0]!.monthlyLastDayOfMonth).toBe(false);
  });

  it('round-trips MONTHLY;BYMONTHDAY=-1 (LDOM) through import → export', () => {
    const originalIcs = wrap(vevent('FREQ=MONTHLY;BYMONTHDAY=-1', '20260131T090000Z'));
    const { drafts } = service.importFromIcs(originalIcs);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.recurrence).toBe(ScheduleRecurrence.MONTHLY);
    expect(drafts[0]!.monthlyLastDayOfMonth).toBe(true);
    expect(drafts[0]!.monthlyDayOfMonth).toBeNull();

    // Materialise into a Schedule-like object and re-export.
    const schedule = {
      id: '00000000-0000-0000-0000-000000000001',
      name: drafts[0]!.name,
      recurrence: ScheduleRecurrence.MONTHLY,
      startsAt: drafts[0]!.startsAt ? new Date(drafts[0]!.startsAt) : null,
      endsAt: drafts[0]!.endsAt ? new Date(drafts[0]!.endsAt) : null,
      startTimeOfDay: drafts[0]!.startTimeOfDay,
      endTimeOfDay: drafts[0]!.endTimeOfDay,
      daysOfWeek: drafts[0]!.daysOfWeek ?? [],
      monthlyDayOfMonth: null,
      monthlyLastDayOfMonth: true,
      priority: 50,
    } as unknown as Schedule;

    const exported = service.exportToIcs(schedule);
    expect(exported).toContain('BYMONTHDAY=-1');
    expect(exported).toContain('FREQ=MONTHLY');
  });

  it('skips (does NOT abort on) a FREQ=YEARLY VEVENT, reporting the reason', () => {
    const ics = wrap(vevent('FREQ=YEARLY', '20260101T000000Z'));
    const { drafts, skipped } = service.importFromIcs(ics);
    expect(drafts).toHaveLength(0);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toContain('FREQ=YEARLY');
  });

  it('imports the mappable events and skips only the unsupported ones in a mixed feed', () => {
    // A realistic Google/Outlook-style feed: bounded weekly office hours +
    // a monthly report day + one YEARLY holiday the model can't express.
    const ics = wrapMany([
      vevent(
        'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20270101T000000Z',
        '20260105T090000Z',
        '20260105T173000Z',
        'Office hours',
      ),
      vevent('FREQ=MONTHLY;BYMONTHDAY=1', '20260101T080000Z', '20260101T090000Z', 'Monthly report'),
      vevent('FREQ=YEARLY', '20260101T000000Z', undefined, 'New Year'),
    ]);
    const { drafts, skipped } = service.importFromIcs(ics);
    expect(drafts).toHaveLength(2);
    expect(drafts[0]!.recurrence).toBe(ScheduleRecurrence.WEEKLY);
    expect(drafts[0]!.daysOfWeek).toEqual([1, 2, 3, 4, 5]);
    expect(drafts[0]!.startTimeOfDay).toBe('09:00');
    expect(drafts[0]!.endTimeOfDay).toBe('17:30');
    expect(drafts[1]!.recurrence).toBe(ScheduleRecurrence.MONTHLY);
    expect(drafts[1]!.monthlyDayOfMonth).toBe(1);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.name).toBe('New Year');
    expect(skipped[0]!.reason).toContain('FREQ=YEARLY');
  });

  it('extracts time-of-day from timed DTSTART/DTEND', () => {
    // UTC DTSTART/DTEND → resolver stores HH:mm of the UTC clock.
    const ics = wrap(vevent('FREQ=DAILY', '20260101T093000Z', '20260101T170000Z'));
    const { drafts } = service.importFromIcs(ics);
    expect(drafts[0]!.startTimeOfDay).toBe('09:30');
    expect(drafts[0]!.endTimeOfDay).toBe('17:00');
  });

  function wrapMany(events: string[]): string {
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//test//EN',
      ...events,
      'END:VCALENDAR',
    ].join('\r\n');
  }

  it('rejects an .ics with more than 500 VEVENTs BEFORE parsing any event (DoS cap)', () => {
    const events: string[] = [];
    for (let i = 0; i < 501; i += 1) {
      events.push(
        vevent('FREQ=DAILY', '20260101T090000Z', '20260101T170000Z', 'Evt ' + i),
      );
    }
    const ics = wrapMany(events);

    // Spy on the private per-VEVENT parser to prove the cap short-circuits
    // BEFORE the fan-out loop ever runs.
    const parseSpy = jest.spyOn(
      service as unknown as { parseVevent: (v: unknown) => unknown },
      'parseVevent',
    );

    try {
      service.importFromIcs(ics);
      fail('expected BadRequestException');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(BadRequestException);
      const resp = (error as BadRequestException).getResponse() as {
        code?: string;
      };
      expect(resp.code).toBe('ICAL_TOO_MANY_EVENTS');
    }
    expect(parseSpy).not.toHaveBeenCalled();
    parseSpy.mockRestore();
  });

  it('accepts an .ics at exactly the 500-VEVENT cap', () => {
    const events: string[] = [];
    for (let i = 0; i < 500; i += 1) {
      events.push(
        vevent('FREQ=DAILY', '20260101T090000Z', '20260101T170000Z', 'Evt ' + i),
      );
    }
    const { drafts } = service.importFromIcs(wrapMany(events));
    expect(drafts).toHaveLength(500);
  });
});
