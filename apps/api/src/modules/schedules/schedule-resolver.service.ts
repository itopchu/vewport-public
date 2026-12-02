import { Injectable } from '@nestjs/common';
import {
  ScheduleRecurrence,
  ScheduleTargetType,
  type ScheduleCandidate,
} from '@vewport/shared-types';

/**
 * Server-side authoritative schedule resolver (Decision #79).
 *
 * Ports the priority + active-window logic from the pre-4.4 player-side
 * `apps/player/src/engine/ScheduleResolver.ts` (148 lines) and adds:
 *   - day-parting via `startTimeOfDay`/`endTimeOfDay`,
 *   - WEEKLY `daysOfWeek` filter,
 *   - MONTHLY recurrence,
 *   - `nextBoundaryAt` computation used by the ticker to schedule wake-ups.
 *
 * Priority rules (Spec §9.3 + CHECKLIST "More specific target wins ties"):
 *   1. SCREEN-targeted schedules beat SCREEN_GROUP-targeted.
 *   2. Within target, recurrence specificity: ONCE > DAILY > WEEKLY > MONTHLY > ALWAYS.
 *   3. Within recurrence, higher numeric `priority` wins.
 *   4. Ties broken by later `startsAt`.
 *
 * Timezone correctness (P0 fix): recurring day-parting / weekly / monthly
 * windows describe a tenant's *wall-clock* office hours, so they must be
 * evaluated in the tenant's IANA timezone — NOT the API server's clock
 * (which runs UTC in production). The effective zone for a candidate is, in
 * order of precedence:
 *   1. the candidate's own `timezone` override (per-schedule),
 *   2. the `defaultTimeZone` passed by the caller (the org timezone),
 *   3. `"UTC"`.
 * Absolute `startsAt`/`endsAt` clamps compare epoch milliseconds and are
 * therefore zone-independent — they are left untouched.
 *
 * Pure — no I/O. Unit-testable with fake `now` + an explicit zone.
 */

const DEFAULT_TIME_ZONE = 'UTC';

/**
 * The tenant-local wall-clock decomposition of a UTC instant, in the zone
 * the schedule is evaluated against. All fields use civil-calendar
 * conventions: `month` is 0-indexed (JS `Date.getMonth()` convention),
 * `isoDayOfWeek` is 1..7 (Mon..Sun).
 */
interface ZonedParts {
  year: number;
  month: number; // 0..11
  day: number; // 1..31
  isoDayOfWeek: number; // 1..7 (Mon..Sun)
  secondsOfDay: number; // 0..86399
}

const TARGET_RANK: Record<ScheduleTargetType, number> = {
  [ScheduleTargetType.SCREEN]: 0,
  [ScheduleTargetType.SCREEN_GROUP]: 1,
};

const RECURRENCE_RANK: Record<ScheduleRecurrence, number> = {
  [ScheduleRecurrence.ONCE]: 0,
  [ScheduleRecurrence.DAILY]: 1,
  [ScheduleRecurrence.WEEKLY]: 2,
  [ScheduleRecurrence.MONTHLY]: 3,
  [ScheduleRecurrence.ALWAYS]: 4,
};

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

export interface ResolveResult {
  winning: ScheduleCandidate | null;
  nextBoundaryAt: Date | null;
}

@Injectable()
export class ScheduleResolverService {
  /**
   * @param candidates       schedule rules in scope for the screen.
   * @param now              the current UTC instant.
   * @param defaultTimeZone  the org's IANA timezone, applied to any candidate
   *                         without its own `timezone` override. Defaults to
   *                         `"UTC"` so existing UTC tenants are unaffected.
   */
  resolveActive(
    candidates: ScheduleCandidate[],
    now: Date,
    defaultTimeZone: string = DEFAULT_TIME_ZONE,
  ): ResolveResult {
    const zone = this.normalizeTimeZone(defaultTimeZone);
    const active = candidates.filter((c) => this.isActive(c, now, zone));
    active.sort((a, b) => this.compareCandidates(a, b));
    const winning = active[0] ?? null;
    const nextBoundaryAt = this.computeNextBoundary(candidates, now, zone);
    return { winning, nextBoundaryAt };
  }

  /**
   * @param defaultTimeZone falls back through the candidate's own override
   *   then to `"UTC"`. Exposed for unit tests that evaluate a single rule.
   */
  isActive(c: ScheduleCandidate, now: Date, defaultTimeZone: string = DEFAULT_TIME_ZONE): boolean {
    const nowMs = now.getTime();
    const startMs = c.startsAt ? Date.parse(c.startsAt) : null;
    const endMs = c.endsAt ? Date.parse(c.endsAt) : null;
    if (startMs !== null && Number.isNaN(startMs)) return false;
    if (endMs !== null && Number.isNaN(endMs)) return false;

    // Global window clamp — applies to every recurrence mode. These are
    // absolute UTC instants (epoch-ms comparison), so timezone is irrelevant.
    if (startMs !== null && nowMs < startMs) return false;
    if (endMs !== null && nowMs >= endMs) return false;

    // Recurring day-parting is evaluated against the tenant's wall clock.
    const zone = this.zoneForCandidate(c, defaultTimeZone);
    const parts = this.zonedParts(now, zone);

    switch (c.recurrence) {
      case ScheduleRecurrence.ALWAYS:
        return true;

      case ScheduleRecurrence.ONCE:
        // ONCE uses only the startsAt/endsAt window — already validated above.
        // We REQUIRE both ends for ONCE.
        return startMs !== null && endMs !== null;

      case ScheduleRecurrence.DAILY:
        return this.isWithinTimeOfDay(parts.secondsOfDay, c);

      case ScheduleRecurrence.WEEKLY:
        if (!this.matchesDayOfWeek(parts.isoDayOfWeek, c.daysOfWeek ?? [])) {
          return false;
        }
        return this.isWithinTimeOfDay(parts.secondsOfDay, c);

      case ScheduleRecurrence.MONTHLY: {
        if (c.monthlyLastDayOfMonth) {
          const ldom = this.lastDayOfMonth(parts.year, parts.month);
          if (parts.day !== ldom) return false;
          return this.isWithinTimeOfDay(parts.secondsOfDay, c);
        }
        if (c.monthlyDayOfMonth === null) return false;
        if (parts.day !== c.monthlyDayOfMonth) return false;
        return this.isWithinTimeOfDay(parts.secondsOfDay, c);
      }

      default: {
        const exhaustive: never = c.recurrence;
        void exhaustive;
        return false;
      }
    }
  }

  /** Effective IANA zone for one candidate: override → default → UTC. */
  private zoneForCandidate(c: ScheduleCandidate, defaultTimeZone: string): string {
    if (c.timezone && c.timezone.length > 0) {
      return this.normalizeTimeZone(c.timezone);
    }
    return this.normalizeTimeZone(defaultTimeZone);
  }

  /**
   * Validate an IANA zone via the Intl machinery (the repo's established tz
   * approach — see `packages/renderer/src/elements/widgets/clock.ts`). An
   * unknown / malformed zone falls back to UTC rather than throwing, so a bad
   * stored value can never crash content resolution for an entire screen.
   */
  private normalizeTimeZone(tz: string | null | undefined): string {
    if (!tz || tz.length === 0) return DEFAULT_TIME_ZONE;
    try {
      // Constructing with the zone throws RangeError for unknown identifiers.
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return tz;
    } catch {
      return DEFAULT_TIME_ZONE;
    }
  }

  /**
   * Decompose a UTC instant into the tenant-local civil calendar fields used
   * by recurrence matching. Uses `Intl.DateTimeFormat` with an explicit
   * `timeZone` so the result is independent of the host process's clock.
   */
  private zonedParts(now: Date, zone: string): ZonedParts {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      weekday: 'short',
    });
    const map: Record<string, string> = {};
    for (const part of fmt.formatToParts(now)) {
      if (part.type !== 'literal') map[part.type] = part.value;
    }
    const year = Number(map['year']);
    const month = Number(map['month']) - 1; // Intl is 1..12; we keep 0..11.
    const day = Number(map['day']);
    // `hour` can come back as "24" at midnight under hour12:false in some
    // engines — normalise to 0 so secondsOfDay stays in [0, 86400).
    let hour = Number(map['hour']);
    if (hour === 24) hour = 0;
    const minute = Number(map['minute']);
    const second = Number(map['second']);
    const secondsOfDay = hour * 3600 + minute * 60 + second;
    const isoDayOfWeek = this.weekdayToIso(map['weekday']);
    return { year, month, day, isoDayOfWeek, secondsOfDay };
  }

  /** Map the `en-US` short weekday label to ISO 1..7 (Mon..Sun). */
  private weekdayToIso(weekday: string | undefined): number {
    switch (weekday) {
      case 'Mon':
        return 1;
      case 'Tue':
        return 2;
      case 'Wed':
        return 3;
      case 'Thu':
        return 4;
      case 'Fri':
        return 5;
      case 'Sat':
        return 6;
      case 'Sun':
        return 7;
      default:
        return 7;
    }
  }

  private compareCandidates(a: ScheduleCandidate, b: ScheduleCandidate): number {
    const targetDelta = TARGET_RANK[a.targetType] - TARGET_RANK[b.targetType];
    if (targetDelta !== 0) return targetDelta;

    const recDelta = RECURRENCE_RANK[a.recurrence] - RECURRENCE_RANK[b.recurrence];
    if (recDelta !== 0) return recDelta;

    const priorityDelta = b.priority - a.priority;
    if (priorityDelta !== 0) return priorityDelta;

    const aStart = this.parseTs(a.startsAt);
    const bStart = this.parseTs(b.startsAt);
    if (aStart !== bStart) return aStart > bStart ? -1 : 1;
    // Database row order is not a tie-breaker. UUID lexical order is stable
    // across the ticker, config polling, and metadata snapshot readers.
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  /**
   * Returns true when the tenant-local seconds-of-day `nowSec` falls inside
   * [startTimeOfDay, endTimeOfDay). Null bounds collapse to "all day".
   * Supports overnight windows where end < start (e.g. 22:00..06:00).
   */
  private isWithinTimeOfDay(nowSec: number, c: ScheduleCandidate): boolean {
    const startSec = this.timeOfDayToSeconds(c.startTimeOfDay);
    const endSec = this.timeOfDayToSeconds(c.endTimeOfDay);
    if (startSec === null && endSec === null) return true;

    const start = startSec ?? 0;
    const end = endSec ?? 86_400;

    if (start === end) return true; // degenerate — treat as all day
    if (end > start) return nowSec >= start && nowSec < end;
    // Overnight window: active if we're past start OR before end.
    return nowSec >= start || nowSec < end;
  }

  private timeOfDayToSeconds(hhmmss: string | null): number | null {
    if (!hhmmss) return null;
    const parts = hhmmss.split(':').map((x) => Number(x));
    if (parts.some((n) => Number.isNaN(n))) return null;
    const [h = 0, m = 0, s = 0] = parts;
    return h * 3600 + m * 60 + s;
  }

  private matchesDayOfWeek(isoDayOfWeek: number, daysOfWeek: number[]): boolean {
    if (!daysOfWeek || daysOfWeek.length === 0) return false;
    return daysOfWeek.includes(isoDayOfWeek);
  }

  private parseTs(ts: string | null): number {
    if (ts === null) return Number.NEGATIVE_INFINITY;
    const n = Date.parse(ts);
    return Number.isNaN(n) ? Number.NEGATIVE_INFINITY : n;
  }

  /**
   * Best-effort "when does the winner change next?" estimate. For active
   * candidates the boundary is the earlier of `endsAt` or end-of-window today;
   * for upcoming candidates the boundary is the earlier of `startsAt` or
   * start-of-window on the next matching day. The minimum of those is the
   * tick deadline.
   *
   * This is a HINT for the ticker, not a correctness guarantee. The ticker
   * always re-evaluates on its 60s cadence regardless.
   */
  private computeNextBoundary(
    candidates: ScheduleCandidate[],
    now: Date,
    defaultTimeZone: string,
  ): Date | null {
    const nowMs = now.getTime();
    let earliest: number | null = null;
    for (const c of candidates) {
      const zone = this.zoneForCandidate(c, defaultTimeZone);
      const boundary = this.nextBoundaryForCandidate(c, now, zone);
      if (boundary !== null && boundary > nowMs) {
        if (earliest === null || boundary < earliest) earliest = boundary;
      }
    }
    return earliest === null ? null : new Date(earliest);
  }

  private nextBoundaryForCandidate(c: ScheduleCandidate, now: Date, zone: string): number | null {
    const nowMs = now.getTime();
    if (c.endsAt) {
      const endMs = Date.parse(c.endsAt);
      if (!Number.isNaN(endMs) && endMs > nowMs) {
        return endMs;
      }
    }
    if (c.startsAt) {
      const startMs = Date.parse(c.startsAt);
      if (!Number.isNaN(startMs) && startMs > nowMs) {
        return startMs;
      }
    }

    // MONTHLY-LDOM: the next firing day is the last day of this month (if
    // still in the future) or the last day of next month. Compose with the
    // schedule's start-of-window time-of-day for a concrete timestamp.
    if (c.recurrence === ScheduleRecurrence.MONTHLY && c.monthlyLastDayOfMonth) {
      return this.nextMonthlyLdomBoundary(c, now, zone);
    }

    // For recurring schedules with time-of-day, the next same-day or next-day
    // boundary (either start or end of the window) is a good approximation.
    // The window seconds are tenant-local, so we anchor them to the tenant's
    // local midnight (converted back to a UTC epoch) rather than the server's.
    const startSec = this.timeOfDayToSeconds(c.startTimeOfDay);
    const endSec = this.timeOfDayToSeconds(c.endTimeOfDay);
    if (startSec === null && endSec === null) return null;

    const parts = this.zonedParts(now, zone);
    const candidates: number[] = [];
    if (startSec !== null) {
      const startMsToday = this.zonedCivilToUtcMs(
        parts.year,
        parts.month,
        parts.day,
        startSec,
        zone,
      );
      if (startMsToday > nowMs) candidates.push(startMsToday);
      else candidates.push(startMsToday + MS_PER_DAY);
    }
    if (endSec !== null) {
      const endMsToday = this.zonedCivilToUtcMs(parts.year, parts.month, parts.day, endSec, zone);
      if (endMsToday > nowMs) candidates.push(endMsToday);
      else candidates.push(endMsToday + MS_PER_DAY);
    }
    if (candidates.length === 0) return null;
    return Math.min(...candidates);
  }

  /**
   * Convert a tenant-local civil datetime (`year`, 0-indexed `month`, `day`,
   * `secondsOfDay`) into the matching UTC epoch ms for the given IANA zone.
   *
   * Strategy: treat the civil fields as if they were UTC to get a provisional
   * instant, read what wall-clock that instant maps to in `zone`, and correct
   * by the difference. One correction pass is exact for every fixed offset and
   * for all but the ~1h/year DST-transition seam, where a 60s ticker re-tick
   * absorbs any residual skew — this remains a HINT, not a guarantee.
   */
  private zonedCivilToUtcMs(
    year: number,
    month: number,
    day: number,
    secondsOfDay: number,
    zone: string,
  ): number {
    const hour = Math.floor(secondsOfDay / 3600);
    const minute = Math.floor((secondsOfDay % 3600) / 60);
    const second = secondsOfDay % 60;
    const asUtc = Date.UTC(year, month, day, hour, minute, second, 0);
    const seen = this.zonedParts(new Date(asUtc), zone);
    const seenUtc = Date.UTC(
      seen.year,
      seen.month,
      seen.day,
      Math.floor(seen.secondsOfDay / 3600),
      Math.floor((seen.secondsOfDay % 3600) / 60),
      seen.secondsOfDay % 60,
      0,
    );
    // `asUtc` is the target civil time; `seenUtc` is the civil time the zone
    // actually shows for that instant. The offset between them is the zone's
    // offset; subtract it so the corrected instant shows the target civil time.
    return asUtc - (seenUtc - asUtc);
  }

  /**
   * Returns the last day of the given calendar month, 1..31.
   * `monthIndex` is 0-indexed (JS `Date.getMonth()` convention).
   */
  private lastDayOfMonth(year: number, monthIndex: number): number {
    // Day 0 of the next month rolls back to the last day of the target month.
    return new Date(year, monthIndex + 1, 0).getDate();
  }

  /**
   * Compute the next firing timestamp for a MONTHLY+LDOM candidate. If the
   * current month's last day is still in the future (including later today)
   * we fire on that; otherwise we roll over to next month's last day. The
   * candidate's `startTimeOfDay` (or midnight if null) is applied as the
   * clock time on the LDOM date, evaluated in the tenant's timezone.
   */
  private nextMonthlyLdomBoundary(c: ScheduleCandidate, now: Date, zone: string): number | null {
    const nowMs = now.getTime();
    const startSec = this.timeOfDayToSeconds(c.startTimeOfDay) ?? 0;
    const parts = this.zonedParts(now, zone);

    // Build the LDOM firing instant for (`year`, `monthIndex`) in the tenant
    // zone. `monthIndex` may be 12 (December rollover) — normalise into the
    // following January via plain calendar arithmetic before resolving the
    // last day of that month.
    const buildAt = (year: number, monthIndex: number): number => {
      const normYear = year + Math.floor(monthIndex / 12);
      const normMonth = ((monthIndex % 12) + 12) % 12;
      const day = this.lastDayOfMonth(normYear, normMonth);
      return this.zonedCivilToUtcMs(normYear, normMonth, day, startSec, zone);
    };

    const thisMonth = buildAt(parts.year, parts.month);
    if (thisMonth > nowMs) return thisMonth;

    return buildAt(parts.year, parts.month + 1);
  }
}
