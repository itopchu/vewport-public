import type {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
} from './enums';

export interface ScheduleRule {
  id: string;
  organizationId: string;
  name: string;
  targetType: ScheduleTargetType;
  targetId: string;
  contentType: ScheduleContentType;
  contentId: string;
  recurrence: ScheduleRecurrence;
  startsAt: string | null;
  endsAt: string | null;
  startTimeOfDay: string | null;
  endTimeOfDay: string | null;
  daysOfWeek: number[];
  monthlyDayOfMonth: number | null;
  /**
   * MONTHLY last-day-of-month lift. When true, the resolver ignores
   * `monthlyDayOfMonth` and fires on the last calendar day of the month
   * (28/29 Feb, 30/31 for the long months). Mutually exclusive with
   * `monthlyDayOfMonth`; only meaningful when `recurrence === 'monthly'`.
   */
  monthlyLastDayOfMonth: boolean;
  /**
   * Optional IANA timezone override for this rule's recurring day-parting
   * (e.g. `"Europe/Amsterdam"`). When null the resolver falls back to the
   * owning organization's timezone (`Organization.settings.timezone`), and
   * finally to `"UTC"`. Only affects the recurring DAILY/WEEKLY/MONTHLY
   * time-of-day evaluation — absolute `startsAt`/`endsAt` are always UTC
   * instants and are unaffected by this field.
   */
  timezone: string | null;
  priority: number;
  createdAt: string;
  updatedAt: string;
  createdByUserId: string | null;
}

/**
 * Narrow projection of a ScheduleRule used by the resolver. Also the shape
 * the server's `findForScreen` helper returns — only what `resolveActive`
 * needs to pick a winner and compute the next boundary.
 */
export interface ScheduleCandidate {
  id: string;
  targetType: ScheduleTargetType;
  recurrence: ScheduleRecurrence;
  priority: number;
  startsAt: string | null;
  endsAt: string | null;
  startTimeOfDay: string | null;
  endTimeOfDay: string | null;
  daysOfWeek: number[];
  monthlyDayOfMonth: number | null;
  monthlyLastDayOfMonth: boolean;
  /**
   * Per-rule IANA timezone override for recurring day-parting evaluation.
   * Null means "use the resolver's default zone" (the org timezone, then
   * UTC). See {@link ScheduleRule.timezone}.
   */
  timezone: string | null;
  contentType: ScheduleContentType;
  contentId: string;
}

/**
 * Cold-boot snapshot on `PlayerConfig.activeSchedule`. When a schedule wins
 * its content is inlined into `activeDesign` or `activePlaylist`; this
 * metadata block tells the admin / debug overlay which schedule rule
 * drove the selection and when the next boundary is.
 */
export interface ActiveSchedule {
  id: string;
  name: string;
  resolvedAt: string;
  nextBoundaryAt: string | null;
}

export const DEFAULT_SCHEDULE_PRIORITY = 50;
export const SCHEDULE_PRIORITY_MIN = 0;
export const SCHEDULE_PRIORITY_MAX = 100;

/**
 * One resolved occupancy interval within a single local day. Represents the
 * WINNING schedule (after the resolver's priority + specificity rules) for a
 * contiguous minute-range, expressed as minutes since that day's local
 * midnight in the occupancy timezone. Gaps (no active schedule) are simply
 * absent — the consumer renders them as "nothing scheduled". During a real gap
 * a screen plays its assigned `currentPlaylistId`, else the org's
 * `defaultContentPlaylistId` (ADR 184), else blank.
 */
export interface ScheduleOccupancySegment {
  /** Minutes since local midnight where the winner starts (0..1440). */
  startMinute: number;
  /** Minutes since local midnight where the winner ends (0..1440, exclusive). */
  endMinute: number;
  contentType: ScheduleContentType;
  contentId: string;
  scheduleId: string;
  scheduleName: string;
  priority: number;
}

/** One day of resolved occupancy segments. */
export interface ScheduleOccupancyDay {
  /** Civil date 'YYYY-MM-DD' in the occupancy `timezone`. */
  date: string;
  segments: ScheduleOccupancySegment[];
}

/**
 * A 7-day resolved-occupancy grid for one screen: the RESOLVED WINNER per
 * interval across the week, computed by sampling the authoritative
 * ScheduleResolver at each recurrence/day-part boundary. This is the single
 * source of truth so a calendar visualization matches what players actually
 * show.
 */
export interface ScheduleOccupancy {
  screenId: string;
  /** The IANA zone the winners were resolved + laid out in (org/site). */
  timezone: string;
  /** Echoed 'YYYY-MM-DD' local date the week started on. */
  weekStart: string;
  days: ScheduleOccupancyDay[];
}
