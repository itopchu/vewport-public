import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type {
  ScheduleCandidate,
  ScheduleOccupancy,
  ScheduleOccupancyDay,
  ScheduleOccupancySegment,
} from '@vewport/shared-types';
import { Screen } from '../screens/entities/screen.entity';
import { OrganizationsService } from '../organizations/organizations.service';
import type { Schedule } from './entities/schedule.entity';
import { ScheduleResolverService } from './schedule-resolver.service';
import { SchedulesService } from './schedules.service';

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_DAY = 1_440;
const DAYS_PER_WEEK = 7;
const DEFAULT_TIME_ZONE = 'UTC';

/**
 * Defensive cap on boundary-walk iterations for a single week. Each iteration
 * advances the cursor to the resolver's `nextBoundaryAt` (strictly in the
 * future), so a well-formed candidate set converges in a handful of steps per
 * day. The cap only guards against a pathological candidate that could emit a
 * dense boundary stream; 2000 is far above any realistic 7-day boundary count.
 */
const MAX_ITERATIONS = 2000;

/** The tenant-local civil decomposition of a UTC instant, in a given zone. */
interface ZonedParts {
  year: number;
  month: number; // 0..11
  day: number; // 1..31
  secondsOfDay: number; // 0..86399
}

/**
 * Resolves a screen's 7-day occupancy grid — the RESOLVED WINNER per interval
 * across a week (ADR 181). Walks each recurrence/day-part boundary using the
 * PURE {@link ScheduleResolverService} (the same authority the ticker uses),
 * so the visualization matches what a player would actually show. Gaps are
 * absent segments; the caller renders those as default-content/blank.
 *
 * Timezone: segments are laid out on the org timezone's local-day grid (the
 * resolver's default zone). Per-schedule `timezone` overrides still steer each
 * candidate's own active windows inside `resolveActive` — the grid is simply
 * expressed in the org zone, which is the calendar the operator sees.
 */
@Injectable()
export class ScheduleOccupancyService {
  private readonly logger = new Logger(ScheduleOccupancyService.name);

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    private readonly schedules: SchedulesService,
    private readonly resolver: ScheduleResolverService,
    private readonly organizations: OrganizationsService,
  ) {}

  /**
   * @param orgId     tenant scope — every read is org-filtered.
   * @param screenId  the screen whose candidates drive the grid.
   * @param weekStart local calendar date 'YYYY-MM-DD' the week begins on.
   */
  async getOccupancy(
    orgId: string,
    screenId: string,
    weekStart: string,
  ): Promise<ScheduleOccupancy> {
    // Tenant isolation (Rule 6): confirm the screen belongs to the org before
    // exposing its schedule layout. A bare-id lookup would leak cross-tenant.
    const screen = await this.screenRepo.findOne({
      where: { id: screenId, organizationId: orgId },
    });
    if (!screen) {
      throw new NotFoundException('Screen ' + screenId + ' not found');
    }

    const zone = this.normalizeTimeZone(await this.resolveOrgTimeZone(orgId));

    const schedules = await this.schedules.findSchedulesForScreen(
      orgId,
      screenId,
    );
    const nameById = new Map<string, string>();
    const candidates: ScheduleCandidate[] = schedules.map((s) => {
      nameById.set(s.id, s.name);
      return this.toCandidate(s);
    });

    const [y, m, d] = weekStart.split('-').map((x) => Number(x));
    // Local midnight (UTC epoch) at the start of each of the 8 day-boundaries
    // (day 0..7) so a segment can be clamped to any given local day.
    const dayStartMs: number[] = [];
    const dayDate: string[] = [];
    for (let i = 0; i <= DAYS_PER_WEEK; i += 1) {
      const civil = this.addDaysCivil(y!, m! - 1, d!, i);
      dayStartMs.push(
        this.localMidnightUtcMs(civil.year, civil.month, civil.day, zone),
      );
      if (i < DAYS_PER_WEEK) dayDate.push(this.formatCivilDate(civil));
    }
    const weekStartMs = dayStartMs[0]!;
    const weekEndMs = dayStartMs[DAYS_PER_WEEK]!;

    // Enumerate the COMPLETE set of instants at which any candidate's active
    // state can change within the week, then sample the resolver on each
    // resulting interval. We do NOT rely on the resolver's `nextBoundaryAt`:
    // it is a HINT tuned for the ticker (null for an all-day recurring rule,
    // and for a not-yet-started ONCE it returns `endsAt` before `startsAt`), so
    // walking by it alone steps OVER whole windows and misses the per-day
    // recurrence rollovers of an all-day WEEKLY/MONTHLY rule. A candidate can
    // only change state at: (a) a local-day midnight in ITS OWN resolution zone
    // (recurrence day-of-week/day-of-month matching flips there), (b) its
    // day-part `startTimeOfDay`/`endTimeOfDay` edges on each day, or (c) its
    // absolute `startsAt`/`endsAt`. We enumerate all of those; `resolveActive`
    // remains the SOLE authority on WHO wins at each sampled instant.
    const boundarySet = new Set<number>();
    const addBoundary = (ms: number): void => {
      if (Number.isFinite(ms) && ms > weekStartMs && ms < weekEndMs) {
        boundarySet.add(ms);
      }
    };
    for (const ms of dayStartMs) addBoundary(ms); // org-zone grid day edges
    for (const c of candidates) {
      const cz = c.timezone ? this.normalizeTimeZone(c.timezone) : zone;
      const startMin = this.timeOfDayMinutes(c.startTimeOfDay);
      const endMin = this.timeOfDayMinutes(c.endTimeOfDay);
      // Civil dates -1..+7 around the week cover every candidate-zone local day
      // that can overlap the org-zone week regardless of offset.
      for (let i = -1; i <= DAYS_PER_WEEK; i += 1) {
        const civil = this.addDaysCivil(y!, m! - 1, d!, i);
        const mid = this.localMidnightUtcMs(civil.year, civil.month, civil.day, cz);
        addBoundary(mid); // recurrence day boundary (candidate zone)
        if (startMin !== null) addBoundary(mid + startMin * MS_PER_MINUTE);
        if (endMin !== null) addBoundary(mid + endMin * MS_PER_MINUTE);
      }
      for (const iso of [c.startsAt, c.endsAt]) {
        if (iso) addBoundary(Date.parse(iso));
      }
    }
    const boundaries = [
      weekStartMs,
      ...Array.from(boundarySet).sort((a, b) => a - b),
      weekEndMs,
    ];

    interface RawSeg {
      startMs: number;
      endMs: number;
      winner: ScheduleCandidate | null;
    }
    const raw: RawSeg[] = [];
    // One sample per [boundary[i], boundary[i+1]) interval — the winner is
    // constant across it because no candidate changes state inside it.
    const sampleCount = Math.min(boundaries.length - 1, MAX_ITERATIONS);
    for (let i = 0; i < sampleCount; i += 1) {
      const startMs = boundaries[i]!;
      const endMs = boundaries[i + 1]!;
      if (endMs <= startMs) continue;
      const { winning } = this.resolver.resolveActive(
        candidates,
        new Date(startMs),
        zone,
      );
      raw.push({ startMs, endMs, winner: winning });
    }
    if (boundaries.length - 1 > MAX_ITERATIONS) {
      this.logger.warn(
        'Occupancy boundary count exceeded cap for screen ' +
          screenId +
          ' — grid may be truncated',
      );
    }

    // Coalesce touching same-winner segments (a boundary can fire without the
    // winner changing — e.g. a losing candidate's window opening).
    const merged: RawSeg[] = [];
    for (const seg of raw) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        prev.endMs === seg.startMs &&
        this.sameWinner(prev.winner, seg.winner)
      ) {
        prev.endMs = seg.endMs;
      } else {
        merged.push({ ...seg });
      }
    }

    // Split into per-day segments on the local-day grid.
    const days: ScheduleOccupancyDay[] = [];
    for (let i = 0; i < DAYS_PER_WEEK; i += 1) {
      const start = dayStartMs[i]!;
      const end = dayStartMs[i + 1]!;
      const segments: ScheduleOccupancySegment[] = [];
      for (const seg of merged) {
        if (seg.winner === null) continue;
        const oStart = Math.max(seg.startMs, start);
        const oEnd = Math.min(seg.endMs, end);
        if (oEnd <= oStart) continue;
        const startMinute = this.clampMinute(
          Math.round((oStart - start) / MS_PER_MINUTE),
        );
        const endMinute = this.clampMinute(
          Math.round((oEnd - start) / MS_PER_MINUTE),
        );
        if (endMinute <= startMinute) continue;
        segments.push({
          startMinute,
          endMinute,
          contentType: seg.winner.contentType,
          contentId: seg.winner.contentId,
          scheduleId: seg.winner.id,
          scheduleName: nameById.get(seg.winner.id) ?? 'Schedule',
          priority: seg.winner.priority,
        });
      }
      days.push({ date: dayDate[i]!, segments });
    }

    return { screenId, timezone: zone, weekStart, days };
  }

  private sameWinner(
    a: ScheduleCandidate | null,
    b: ScheduleCandidate | null,
  ): boolean {
    if (a === null || b === null) return a === b;
    return a.id === b.id;
  }

  private clampMinute(n: number): number {
    if (n < 0) return 0;
    if (n > MINUTES_PER_DAY) return MINUTES_PER_DAY;
    return n;
  }

  /**
   * Minutes-since-local-midnight for a `HH:MM[:SS]` day-part time (the schema's
   * `time` column), or null when absent/malformed. Seconds are ignored — the
   * grid is minute-granular.
   */
  private timeOfDayMinutes(t: string | null | undefined): number | null {
    if (!t) return null;
    const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(t.trim());
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  }

  private toCandidate(s: Schedule): ScheduleCandidate {
    return {
      id: s.id,
      targetType: s.targetType,
      recurrence: s.recurrence,
      priority: s.priority,
      startsAt: s.startsAt ? s.startsAt.toISOString() : null,
      endsAt: s.endsAt ? s.endsAt.toISOString() : null,
      startTimeOfDay: s.startTimeOfDay ?? null,
      endTimeOfDay: s.endTimeOfDay ?? null,
      daysOfWeek: s.daysOfWeek ?? [],
      monthlyDayOfMonth: s.monthlyDayOfMonth ?? null,
      monthlyLastDayOfMonth: Boolean(s.monthlyLastDayOfMonth),
      timezone: s.timezone ?? null,
      contentType: s.contentType,
      contentId: s.contentId,
    };
  }

  /**
   * Org IANA timezone (`Organization.settings.timezone`), UTC on any miss —
   * schedule visualization must never fail on a timezone read. Mirrors
   * `ScreensService.resolveOrgTimeZone` (kept private there).
   */
  private async resolveOrgTimeZone(orgId: string): Promise<string> {
    try {
      const org = await this.organizations.findById(orgId);
      const tz = org.settings?.['timezone'];
      return typeof tz === 'string' && tz.length > 0 ? tz : DEFAULT_TIME_ZONE;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to resolve timezone for org ' +
          orgId +
          ', defaulting to UTC: ' +
          err.message,
      );
      return DEFAULT_TIME_ZONE;
    }
  }

  private normalizeTimeZone(tz: string | null | undefined): string {
    if (!tz || tz.length === 0) return DEFAULT_TIME_ZONE;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return tz;
    } catch {
      return DEFAULT_TIME_ZONE;
    }
  }

  /** Advance a civil date by `days` using UTC calendar arithmetic (zone-free). */
  private addDaysCivil(
    year: number,
    month: number,
    day: number,
    days: number,
  ): { year: number; month: number; day: number } {
    const t = new Date(Date.UTC(year, month, day + days));
    return {
      year: t.getUTCFullYear(),
      month: t.getUTCMonth(),
      day: t.getUTCDate(),
    };
  }

  private formatCivilDate(civil: {
    year: number;
    month: number;
    day: number;
  }): string {
    const mm = civil.month + 1;
    const pad = (n: number): string => (n < 10 ? '0' + n : String(n));
    return civil.year + '-' + pad(mm) + '-' + pad(civil.day);
  }

  /**
   * UTC epoch ms of local midnight for a civil date in `zone`. One-correction
   * pass (exact for every fixed offset; a ~1h/year DST seam is immaterial to a
   * day grid). Same technique as the resolver's `zonedCivilToUtcMs`.
   */
  private localMidnightUtcMs(
    year: number,
    month: number,
    day: number,
    zone: string,
  ): number {
    const asUtc = Date.UTC(year, month, day, 0, 0, 0, 0);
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
    return asUtc - (seenUtc - asUtc);
  }

  private zonedParts(instant: Date, zone: string): ZonedParts {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const map: Record<string, string> = {};
    for (const part of fmt.formatToParts(instant)) {
      if (part.type !== 'literal') map[part.type] = part.value;
    }
    let hour = Number(map['hour']);
    if (hour === 24) hour = 0;
    return {
      year: Number(map['year']),
      month: Number(map['month']) - 1,
      day: Number(map['day']),
      secondsOfDay: hour * 3600 + Number(map['minute']) * 60 + Number(map['second']),
    };
  }
}
