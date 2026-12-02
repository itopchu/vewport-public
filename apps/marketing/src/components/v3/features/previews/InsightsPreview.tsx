/**
 * Insights surface mock — three stat cells plus a 7-day plays bar chart.
 * Re-skinned clean: hairline `border-line` frame, `bg-bg-elevated` body, tnum
 * on every figure (8,420 plays / 99.6% uptime). Bar heights are expressed in
 * REM (not px) so they scale with the user's root font size.
 */
import { PreviewSurface } from '@/components/v3/features/previews/PreviewSurface';

export function InsightsPreview(): JSX.Element {
  const stats = [
    { label: 'Plays', value: '8,420' },
    { label: 'Uptime', value: '99.6%' },
    { label: 'Top asset', value: 'Lunch menu' },
  ] as const;
  // Heights in rem so the chart scales with root font size (no raw px).
  const bars = [2.25, 3, 2.625, 3.75, 3.375, 2.8125, 3.5625] as const;
  const days = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;

  return (
    <PreviewSurface title="Last 7 days" meta="11 screens">
      <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-2.5">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-md border border-line bg-bg-inset p-2.5">
            <div className="t-label text-ink-3">{stat.label}</div>
            <div className="tnum mt-1 truncate font-display text-sm font-semibold text-ink-1">
              {stat.value}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-4 grid grid-cols-7 items-end gap-1.5">
        {bars.map((height, i) => (
          <div
            key={i}
            className="rounded-sm bg-accent-soft"
            style={{ height: `${height}rem` }}
            aria-hidden="true"
          />
        ))}
      </div>
      <div className="mt-1.5 grid grid-cols-7 gap-1.5 text-center text-xs text-ink-3">
        {days.map((day, i) => (
          <span key={i}>{day}</span>
        ))}
      </div>
    </PreviewSurface>
  );
}
