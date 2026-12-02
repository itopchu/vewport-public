/**
 * Connection-status pill shown on the served screen, top-right.
 *
 * Two tones share one component (Rule 14 — one shared component, no per-state
 * forks):
 *   - `offline` (red) is shown the WHOLE time the screen is offline, so a lost
 *     connection is always visible to anyone looking at the wall.
 *   - `online` (green) is shown only briefly — a confirmation on (re)connect —
 *     then hidden, so a healthy 24/7 screen carries no permanent indicator that
 *     could burn in. The caller (PlayerView) owns the timing.
 *
 * The two tones are mutually exclusive in time (online only while connected,
 * offline only while offline), so they never overlap at the same position.
 */
interface StatusPillProps {
  tone: 'online' | 'offline';
  visible: boolean;
}

const TONE = {
  online: { label: 'Online', background: 'rgba(22, 163, 74, 0.95)' },
  offline: { label: 'Offline', background: 'rgba(220, 38, 38, 0.95)' },
} as const;

export function StatusPill({ tone, visible }: StatusPillProps): JSX.Element {
  const { label, background } = TONE[tone];
  return (
    <div
      aria-hidden={!visible}
      role="status"
      style={{
        position: 'fixed',
        top: '1rem',
        right: '1rem',
        zIndex: 1000,
        padding: '0.35rem 0.9rem',
        borderRadius: '9999px',
        background,
        color: '#fff',
        fontSize: '0.75rem',
        fontWeight: 600,
        letterSpacing: '0.08em',
        textTransform: 'uppercase',
        boxShadow: '0 4px 14px rgba(0, 0, 0, 0.35)',
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? 'auto' : 'none',
        transform: visible ? 'translateY(0)' : 'translateY(-0.5rem)',
        transition: 'opacity 220ms ease, transform 220ms ease',
      }}
    >
      {label}
    </div>
  );
}
