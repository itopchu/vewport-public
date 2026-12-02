import 'reflect-metadata';
import {
  RETENTION_DAYS,
  REMINDER_DAYS,
  daysUntil,
  retentionDeadlineFrom,
} from '../organization-retention.service';

const DAY = 24 * 60 * 60 * 1000;

describe('organization-retention helpers', () => {
  it('retention deadline is exactly 90 days after the subscription end', () => {
    const ended = new Date('2026-01-01T00:00:00.000Z');
    const deadline = retentionDeadlineFrom(ended);
    expect(RETENTION_DAYS).toBe(90);
    expect(deadline.getTime() - ended.getTime()).toBe(90 * DAY);
  });

  it('daysUntil counts whole days remaining and goes negative when overdue', () => {
    const now = new Date('2026-01-01T12:00:00.000Z');
    expect(daysUntil(new Date(now.getTime() + 90 * DAY), now)).toBe(90);
    expect(daysUntil(new Date(now.getTime() + 1 * DAY), now)).toBe(1);
    expect(daysUntil(new Date(now.getTime()), now)).toBe(0);
    expect(daysUntil(new Date(now.getTime() - 5 * DAY), now)).toBe(-5);
  });

  it('a fresh 90-day deadline hits every reminder milestone exactly once', () => {
    const ended = new Date('2026-03-01T09:00:00.000Z');
    const deadline = retentionDeadlineFrom(ended);
    for (const mark of REMINDER_DAYS) {
      // The day a reminder should fire: `mark` whole days before the
      // deadline. daysUntil must equal `mark` so sweep().includes() hits.
      const sweepDay = new Date(deadline.getTime() - mark * DAY);
      expect(daysUntil(deadline, sweepDay)).toBe(mark);
    }
    // Sanity: the milestones are the agreed 60 / 14 / 1.
    expect([...REMINDER_DAYS]).toEqual([60, 14, 1]);
  });

  it('does not fire a reminder on a non-milestone day', () => {
    const deadline = new Date('2026-06-01T00:00:00.000Z');
    const day = new Date(deadline.getTime() - 30 * DAY);
    expect(REMINDER_DAYS.includes(daysUntil(deadline, day))).toBe(false);
  });
});
