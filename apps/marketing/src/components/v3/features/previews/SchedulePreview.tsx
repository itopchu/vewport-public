/**
 * Schedule surface mock — today's slot list with monospace start times and a
 * status dot (accent for an active takeover slot, line-strong for the standing
 * loop). Re-skinned clean: hairline `border-line` frame, `bg-bg-elevated`,
 * plain labels, tnum on the times.
 */
import { PreviewSurface } from '@/components/v3/features/previews/PreviewSurface';

export function SchedulePreview(): JSX.Element {
  const slots = [
    { time: '07:00', label: 'Breakfast loop', accent: false },
    { time: '11:30', label: 'Lunch menu', accent: true },
    { time: '14:00', label: 'Afternoon highlights', accent: false },
    { time: '17:30', label: 'Dinner specials', accent: true },
    { time: '21:00', label: 'Closing — fallback playlist', accent: false },
  ] as const;

  return (
    <PreviewSurface title="Today" meta="Cafeteria North — 5 screens">
      <ul className="mt-4 divide-y divide-line">
        {slots.map((slot) => (
          <li key={slot.time} className="flex items-center gap-3 py-2.5">
            <span className="tnum font-mono text-xs text-ink-3">{slot.time}</span>
            <span
              aria-hidden="true"
              className={
                'inline-flex h-1.5 w-1.5 rounded-full ' +
                (slot.accent ? 'bg-accent' : 'bg-line-strong')
              }
            />
            <span className="text-sm text-ink-1">{slot.label}</span>
          </li>
        ))}
      </ul>
    </PreviewSurface>
  );
}
