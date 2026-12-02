import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import ICAL, {
  Component as ICALComponent,
  Recur as ICALRecur,
  Time as ICALTime,
} from 'ical.js';
import {
  ScheduleRecurrence,
  DEFAULT_SCHEDULE_PRIORITY,
} from '@vewport/shared-types';
import { CreateScheduleDto } from './dto/create-schedule.dto';
import { Schedule } from './entities/schedule.entity';

/**
 * Partial DTO carrying only the fields an .ics feed can populate. Target +
 * content linkage is layered on top by the import controller via query
 * params — every imported schedule inherits the operator's chosen screen +
 * design. Leaving those out of the parsed payload keeps the service pure
 * and reusable from tests without a DB.
 */
export type ParsedScheduleDraft = Omit<
  CreateScheduleDto,
  'targetType' | 'targetId' | 'contentType' | 'contentId'
>;

/** One VEVENT the parser could not map to a Vewport schedule, with why. */
export interface IcsImportSkip {
  name: string;
  reason: string;
}

/**
 * Result of a tolerant .ics import: the events we could map, plus a
 * per-event record of the ones we could not. A single unmappable VEVENT
 * (FREQ=YEARLY, INTERVAL!=1, a BYSETPOS rule, …) NO LONGER aborts the whole
 * import — real Google/Outlook feeds routinely mix recurrence shapes, so we
 * import what we understand and report the rest precisely.
 */
export interface IcsImportResult {
  drafts: ParsedScheduleDraft[];
  skipped: IcsImportSkip[];
}

/**
 * ISO day-of-week mapping for BYDAY token parsing. RFC 5545 uses two-letter
 * tokens; ISO 8601 uses Monday=1..Sunday=7. The resolver expects ISO.
 */
const BYDAY_TO_ISO: Record<string, number> = {
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
  SU: 7,
};

const ISO_TO_BYDAY: Record<number, string> = {
  1: 'MO',
  2: 'TU',
  3: 'WE',
  4: 'TH',
  5: 'FR',
  6: 'SA',
  7: 'SU',
};

const ICAL_UNSUPPORTED_RRULE = 'ICAL_UNSUPPORTED_RRULE';
const ICAL_PARSE_FAILED = 'ICAL_PARSE_FAILED';
const ICAL_TOO_MANY_EVENTS = 'ICAL_TOO_MANY_EVENTS';

/**
 * Hard cap on the number of VEVENT components accepted from a single .ics
 * import. A 512 KiB feed can encode thousands of VEVENTs, and each one fans
 * out downstream into a schedule row + a ticker nudge + an outbound webhook.
 * We refuse an oversized calendar up front (DoS guard) BEFORE the parse loop
 * rather than letting `createMany` try to materialise it.
 */
const ICS_MAX_VEVENTS = 500;

interface RruleParts {
  freq: string;
  interval: number;
  byday: string[];
  bymonthday: number[];
  unknownKeys: string[];
  raw: string;
}

/**
 * Service responsible for translating between Vewport schedule rules
 * and RFC 5545 iCalendar (.ics) feeds.
 *
 * Supported RRULE shapes (import + export):
 *   - FREQ=DAILY                               → ScheduleRecurrence.DAILY
 *   - FREQ=WEEKLY;BYDAY=MO,TU,…                → ScheduleRecurrence.WEEKLY + daysOfWeek[]
 *   - FREQ=MONTHLY;BYMONTHDAY=N (N in 1..31)   → ScheduleRecurrence.MONTHLY + monthlyDayOfMonth
 *   - FREQ=MONTHLY;BYMONTHDAY=-1               → ScheduleRecurrence.MONTHLY + monthlyLastDayOfMonth
 *   - (no RRULE)                               → ScheduleRecurrence.ONCE
 *
 * Rejected: FREQ=YEARLY, INTERVAL != 1, BYSETPOS, BYYEARDAY, BYWEEKNO,
 * BYMONTH, multi-value BYMONTHDAY, and any other key we don't explicitly
 * model. On reject we throw BadRequestException with code
 * `ICAL_UNSUPPORTED_RRULE` and a detail string echoing the offending rule.
 */
@Injectable()
export class ScheduleIcalService {
  private readonly logger = new Logger(ScheduleIcalService.name);

  /**
   * Parse a raw .ics document into mappable `ParsedScheduleDraft` items (one
   * per VEVENT) plus a per-event `skipped` list for VEVENTs we can't model.
   * Target + content wiring is the caller's job.
   *
   * Document-level problems (empty payload, unparseable VCALENDAR, no VEVENT,
   * too-many-VEVENT DoS cap) still raise `BadRequestException`. Per-VEVENT
   * problems (an unsupported RRULE, a missing DTSTART on one event) are
   * CAUGHT and recorded in `skipped` so a mixed real-world feed imports the
   * events it can. `ical.js` unfolds RFC 5545 folded lines and CRLF for us
   * before we ever see a property.
   */
  importFromIcs(icsText: string): IcsImportResult {
    if (typeof icsText !== 'string' || icsText.trim().length === 0) {
      throw new BadRequestException({
        code: ICAL_PARSE_FAILED,
        message: 'Empty .ics payload',
      });
    }

    let jcal: unknown[];
    try {
      jcal = ICAL.parse(icsText);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn('ICS parse failed: ' + msg);
      throw new BadRequestException({
        code: ICAL_PARSE_FAILED,
        message: 'Could not parse .ics document: ' + msg,
      });
    }

    let vcal: ICALComponent;
    try {
      vcal = new ICALComponent(jcal);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new BadRequestException({
        code: ICAL_PARSE_FAILED,
        message: 'Invalid VCALENDAR container: ' + msg,
      });
    }

    const vevents = vcal.getAllSubcomponents('vevent');
    if (vevents.length === 0) {
      throw new BadRequestException({
        code: ICAL_PARSE_FAILED,
        message: '.ics contains no VEVENT components',
      });
    }
    // DoS guard: reject an oversized calendar BEFORE parsing any VEVENT, so a
    // malicious/huge feed can never turn into thousands of schedule rows +
    // webhook fan-outs.
    if (vevents.length > ICS_MAX_VEVENTS) {
      this.logger.warn(
        'ICS import rejected: ' + vevents.length + ' VEVENTs exceeds cap of ' +
          ICS_MAX_VEVENTS,
      );
      throw new BadRequestException({
        code: ICAL_TOO_MANY_EVENTS,
        message:
          '.ics contains ' + vevents.length +
          ' events; the maximum per import is ' + ICS_MAX_VEVENTS,
      });
    }

    const drafts: ParsedScheduleDraft[] = [];
    const skipped: IcsImportSkip[] = [];
    for (const vevent of vevents) {
      const name = this.summaryOf(vevent);
      try {
        drafts.push(this.parseVevent(vevent));
      } catch (error: unknown) {
        const reason = this.describeSkip(error);
        this.logger.warn('Skipping VEVENT "' + name + '": ' + reason);
        skipped.push({ name, reason });
      }
    }
    return { drafts, skipped };
  }

  /** Best-effort SUMMARY read for skip reporting (never throws). */
  private summaryOf(vevent: ICALComponent): string {
    const summary = vevent.getFirstPropertyValue('summary');
    return typeof summary === 'string' && summary.length > 0
      ? summary.slice(0, 255)
      : 'Imported schedule';
  }

  /** Turn a per-VEVENT parse error into a precise operator-facing reason. */
  private describeSkip(error: unknown): string {
    if (error instanceof BadRequestException) {
      const resp = error.getResponse();
      if (resp !== null && typeof resp === 'object') {
        const r = resp as { message?: unknown; detail?: unknown };
        const parts: string[] = [];
        if (typeof r.message === 'string') parts.push(r.message);
        if (typeof r.detail === 'string') parts.push('(' + r.detail + ')');
        if (parts.length > 0) return parts.join(' ');
      }
      return error.message;
    }
    return error instanceof Error ? error.message : String(error);
  }

  /**
   * Serialize a single schedule entity (or the plain shape returned from a
   * service mapper) into a full VCALENDAR document suitable for download.
   */
  exportToIcs(schedule: Schedule): string {
    const vcal = new ICALComponent(['vcalendar', [], []]);
    vcal.addPropertyWithValue('prodid', '-//Vewport//schedule//EN');
    vcal.addPropertyWithValue('version', '2.0');
    vcal.addPropertyWithValue('calscale', 'GREGORIAN');

    const vevent = new ICALComponent(['vevent', [], []]);
    vevent.addPropertyWithValue('uid', 'schedule-' + schedule.id + '@vewport');
    vevent.addPropertyWithValue('summary', schedule.name);

    const dtstamp = ICALTime.fromJSDate(new Date(), true);
    dtstamp.isDate = false;
    vevent.addPropertyWithValue('dtstamp', dtstamp);

    const { dtstart, dtend } = this.buildDtStartEnd(schedule);
    vevent.addPropertyWithValue('dtstart', dtstart);
    if (dtend !== null) {
      vevent.addPropertyWithValue('dtend', dtend);
    }

    const rrule = this.buildRruleString(schedule);
    if (rrule !== null) {
      vevent.addPropertyWithValue('rrule', ICALRecur.fromString(rrule));
    }

    vcal.addSubcomponent(vevent);
    return vcal.toString();
  }

  // ---- VEVENT → ParsedScheduleDraft ----

  private parseVevent(vevent: ICALComponent): ParsedScheduleDraft {
    const summary = (vevent.getFirstPropertyValue('summary') as string | null) ?? 'Imported schedule';
    const name = summary.length > 255 ? summary.slice(0, 255) : summary;

    const dtstart = vevent.getFirstPropertyValue('dtstart');
    if (!dtstart) {
      throw new BadRequestException({
        code: ICAL_PARSE_FAILED,
        message: 'VEVENT missing DTSTART',
      });
    }
    const startTime = dtstart as ICALTime;
    const dtend = vevent.getFirstPropertyValue('dtend');
    const endTime = dtend ? (dtend as ICALTime) : null;

    const startsAtIso = startTime.toJSDate().toISOString();
    const endsAtIso = endTime ? endTime.toJSDate().toISOString() : null;

    const isAllDay = startTime.isDate === true;
    const startTimeOfDay = isAllDay ? null : this.formatTimeOfDay(startTime);
    const endTimeOfDay = isAllDay || endTime === null ? null : this.formatTimeOfDay(endTime);

    const rruleRaw = vevent.getFirstPropertyValue('rrule');
    if (!rruleRaw) {
      return {
        name,
        recurrence: ScheduleRecurrence.ONCE,
        startsAt: startsAtIso,
        endsAt: endsAtIso,
        startTimeOfDay,
        endTimeOfDay,
        daysOfWeek: [],
        monthlyDayOfMonth: null,
        monthlyLastDayOfMonth: false,
        priority: DEFAULT_SCHEDULE_PRIORITY,
      };
    }

    const rruleStr = this.stringifyRrule(rruleRaw);
    const parts = this.parseRrule(rruleStr);
    return this.rruleToDraft(parts, {
      name,
      startsAtIso,
      endsAtIso,
      startTimeOfDay,
      endTimeOfDay,
    });
  }

  private rruleToDraft(
    parts: RruleParts,
    ctx: {
      name: string;
      startsAtIso: string;
      endsAtIso: string | null;
      startTimeOfDay: string | null;
      endTimeOfDay: string | null;
    },
  ): ParsedScheduleDraft {
    if (parts.interval !== 1) {
      throw this.unsupported(parts.raw, 'INTERVAL=' + parts.interval + ' not supported');
    }
    if (parts.unknownKeys.length > 0) {
      throw this.unsupported(
        parts.raw,
        'Unsupported RRULE parts: ' + parts.unknownKeys.join(','),
      );
    }

    switch (parts.freq) {
      case 'DAILY':
        if (parts.byday.length > 0 || parts.bymonthday.length > 0) {
          throw this.unsupported(parts.raw, 'DAILY with BYDAY/BYMONTHDAY not supported');
        }
        return {
          name: ctx.name,
          recurrence: ScheduleRecurrence.DAILY,
          startsAt: ctx.startsAtIso,
          endsAt: null,
          startTimeOfDay: ctx.startTimeOfDay,
          endTimeOfDay: ctx.endTimeOfDay,
          daysOfWeek: [],
          monthlyDayOfMonth: null,
          monthlyLastDayOfMonth: false,
          priority: DEFAULT_SCHEDULE_PRIORITY,
        };

      case 'WEEKLY': {
        if (parts.byday.length === 0) {
          throw this.unsupported(parts.raw, 'WEEKLY without BYDAY not supported');
        }
        const daysOfWeek: number[] = [];
        for (const token of parts.byday) {
          const iso = BYDAY_TO_ISO[token.toUpperCase()];
          if (iso === undefined) {
            throw this.unsupported(parts.raw, 'Unknown BYDAY token ' + token);
          }
          if (!daysOfWeek.includes(iso)) daysOfWeek.push(iso);
        }
        daysOfWeek.sort((a, b) => a - b);
        return {
          name: ctx.name,
          recurrence: ScheduleRecurrence.WEEKLY,
          startsAt: ctx.startsAtIso,
          endsAt: null,
          startTimeOfDay: ctx.startTimeOfDay,
          endTimeOfDay: ctx.endTimeOfDay,
          daysOfWeek,
          monthlyDayOfMonth: null,
          monthlyLastDayOfMonth: false,
          priority: DEFAULT_SCHEDULE_PRIORITY,
        };
      }

      case 'MONTHLY': {
        if (parts.byday.length > 0) {
          throw this.unsupported(parts.raw, 'MONTHLY with BYDAY not supported');
        }
        if (parts.bymonthday.length !== 1) {
          throw this.unsupported(
            parts.raw,
            'MONTHLY requires exactly one BYMONTHDAY value',
          );
        }
        const d = parts.bymonthday[0]!;
        if (d === -1) {
          return {
            name: ctx.name,
            recurrence: ScheduleRecurrence.MONTHLY,
            startsAt: ctx.startsAtIso,
            endsAt: null,
            startTimeOfDay: ctx.startTimeOfDay,
            endTimeOfDay: ctx.endTimeOfDay,
            daysOfWeek: [],
            monthlyDayOfMonth: null,
            monthlyLastDayOfMonth: true,
            priority: DEFAULT_SCHEDULE_PRIORITY,
          };
        }
        if (d < 1 || d > 31) {
          throw this.unsupported(
            parts.raw,
            'BYMONTHDAY must be 1..31 or -1, got ' + d,
          );
        }
        return {
          name: ctx.name,
          recurrence: ScheduleRecurrence.MONTHLY,
          startsAt: ctx.startsAtIso,
          endsAt: null,
          startTimeOfDay: ctx.startTimeOfDay,
          endTimeOfDay: ctx.endTimeOfDay,
          daysOfWeek: [],
          monthlyDayOfMonth: d,
          monthlyLastDayOfMonth: false,
          priority: DEFAULT_SCHEDULE_PRIORITY,
        };
      }

      case 'YEARLY':
        throw this.unsupported(parts.raw, 'FREQ=YEARLY not supported');

      default:
        throw this.unsupported(parts.raw, 'Unsupported FREQ=' + parts.freq);
    }
  }

  private unsupported(rrule: string, detail: string): BadRequestException {
    return new BadRequestException({
      code: ICAL_UNSUPPORTED_RRULE,
      message: detail,
      detail: rrule,
    });
  }

  /**
   * ical.js returns an `ICAL.Recur` for getFirstPropertyValue('rrule'); its
   * toString() is canonical. We accept a raw string too for robustness in
   * case the upstream library changes.
   */
  private stringifyRrule(raw: unknown): string {
    if (typeof raw === 'string') return raw;
    if (raw !== null && typeof raw === 'object' && 'toString' in raw) {
      return String((raw as { toString: () => string }).toString());
    }
    return String(raw);
  }

  /**
   * Custom RRULE parser. ical.js models RRULE as an object but exposes
   * the `parts` bag with ical-specific naming; parsing the canonical
   * string directly gives us deterministic behaviour + exhaustive
   * unknown-key detection for the spec's rejection list.
   */
  private parseRrule(raw: string): RruleParts {
    // UNTIL / COUNT bound how long a recurrence runs; we don't model a
    // recurrence end, but real Google/Outlook weekly + monthly feeds almost
    // always carry one — treating them as "unsupported" would reject an
    // otherwise perfectly mappable office-hours rule. We accept and ignore
    // them (the recurrence simply has no modelled end date).
    const known = new Set([
      'FREQ',
      'INTERVAL',
      'BYDAY',
      'BYMONTHDAY',
      'WKST',
      'UNTIL',
      'COUNT',
    ]);
    const parts: RruleParts = {
      freq: '',
      interval: 1,
      byday: [],
      bymonthday: [],
      unknownKeys: [],
      raw,
    };
    const segments = raw.split(';').filter((s) => s.length > 0);
    for (const seg of segments) {
      const eq = seg.indexOf('=');
      if (eq < 0) continue;
      const key = seg.slice(0, eq).toUpperCase();
      const val = seg.slice(eq + 1);
      switch (key) {
        case 'FREQ':
          parts.freq = val.toUpperCase();
          break;
        case 'INTERVAL': {
          const n = Number.parseInt(val, 10);
          if (!Number.isFinite(n) || n < 1) {
            throw this.unsupported(raw, 'Invalid INTERVAL value: ' + val);
          }
          parts.interval = n;
          break;
        }
        case 'BYDAY':
          parts.byday = val.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
          break;
        case 'BYMONTHDAY':
          parts.bymonthday = val
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
            .map((s) => Number.parseInt(s, 10));
          if (parts.bymonthday.some((n) => !Number.isFinite(n))) {
            throw this.unsupported(raw, 'Invalid BYMONTHDAY value: ' + val);
          }
          break;
        case 'WKST':
          // Ignored — we always treat Monday as week start (ISO).
          break;
        case 'UNTIL':
        case 'COUNT':
          // Recognised but not modelled — a bounded recurrence still maps to
          // its base DAILY/WEEKLY/MONTHLY rule (see `known` set comment).
          break;
        default:
          if (!known.has(key)) parts.unknownKeys.push(key);
      }
    }
    if (parts.freq.length === 0) {
      throw this.unsupported(raw, 'RRULE missing FREQ');
    }
    return parts;
  }

  private formatTimeOfDay(t: ICALTime): string {
    const pad = (n: number): string => (n < 10 ? '0' + n : String(n));
    return pad(t.hour) + ':' + pad(t.minute);
  }

  // ---- Schedule → VEVENT ----

  private buildDtStartEnd(schedule: Schedule): {
    dtstart: ICALTime;
    dtend: ICALTime | null;
  } {
    // Base date for the DTSTART. Prefer the explicit startsAt, otherwise use
    // "today" composed with the schedule's startTimeOfDay so the exported
    // VEVENT has a real calendar anchor.
    const baseStart: Date = schedule.startsAt
      ? schedule.startsAt
      : this.composeTodayAt(schedule.startTimeOfDay);

    const dtstart = ICALTime.fromJSDate(baseStart, true);
    dtstart.isDate = false;

    let dtend: ICALTime | null = null;
    if (schedule.endsAt) {
      dtend = ICALTime.fromJSDate(schedule.endsAt, true);
      dtend.isDate = false;
    } else if (schedule.endTimeOfDay) {
      // Compose a DTEND with the schedule's endTimeOfDay applied to the
      // DTSTART's calendar date. This keeps VEVENT duration in sync with
      // the clock window for the DAILY/WEEKLY/MONTHLY cases.
      const endSource = new Date(baseStart);
      const parsed = this.parseHhMm(schedule.endTimeOfDay);
      if (parsed !== null) {
        endSource.setUTCHours(parsed.hours, parsed.minutes, 0, 0);
        dtend = ICALTime.fromJSDate(endSource, true);
        dtend.isDate = false;
      }
    }
    return { dtstart, dtend };
  }

  private composeTodayAt(timeOfDay: string | null): Date {
    const now = new Date();
    const today = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
    );
    if (!timeOfDay) return today;
    const parsed = this.parseHhMm(timeOfDay);
    if (parsed === null) return today;
    today.setUTCHours(parsed.hours, parsed.minutes, 0, 0);
    return today;
  }

  private parseHhMm(s: string): { hours: number; minutes: number } | null {
    const m = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(s);
    if (!m) return null;
    return { hours: Number(m[1]), minutes: Number(m[2]) };
  }

  private buildRruleString(schedule: Schedule): string | null {
    switch (schedule.recurrence) {
      case ScheduleRecurrence.ONCE:
      case ScheduleRecurrence.ALWAYS:
        return null;

      case ScheduleRecurrence.DAILY:
        return 'FREQ=DAILY';

      case ScheduleRecurrence.WEEKLY: {
        const days = (schedule.daysOfWeek ?? [])
          .slice()
          .sort((a, b) => a - b)
          .map((d) => ISO_TO_BYDAY[d])
          .filter((t): t is string => typeof t === 'string');
        if (days.length === 0) return 'FREQ=WEEKLY';
        return 'FREQ=WEEKLY;BYDAY=' + days.join(',');
      }

      case ScheduleRecurrence.MONTHLY: {
        if (schedule.monthlyLastDayOfMonth) {
          return 'FREQ=MONTHLY;BYMONTHDAY=-1';
        }
        if (schedule.monthlyDayOfMonth !== null && schedule.monthlyDayOfMonth !== undefined) {
          return 'FREQ=MONTHLY;BYMONTHDAY=' + schedule.monthlyDayOfMonth;
        }
        return 'FREQ=MONTHLY';
      }

      default: {
        const exhaustive: never = schedule.recurrence;
        void exhaustive;
        return null;
      }
    }
  }
}
