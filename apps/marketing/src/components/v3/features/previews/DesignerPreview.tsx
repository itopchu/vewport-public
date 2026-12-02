/**
 * Designer surface mock — a hairline-framed canvas with a Layers rail, the
 * preview artboard, and a Properties rail. Re-skinned clean: `border-line`
 * frame, `bg-bg-inset` body, plain word labels (no codes). The small
 * browser-dot chrome is functional/conventional. The literal `Color · #fff`
 * text is copy, kept verbatim.
 */
import { WindowChrome } from '@/components/v3/WindowChrome';

export function DesignerPreview(): JSX.Element {
  const layers = ['Logo', 'Heading', 'Body', 'CTA', 'Footer'] as const;
  const properties = [
    { label: 'Font', value: 'Display' },
    { label: 'Size', value: '64' },
  ] as const;

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-bg-elevated">
      <WindowChrome dots="sm" className="h-8 gap-1.5 px-3 py-0">
        <span className="ml-2 truncate text-xs text-ink-3">Designer — Welcome screen</span>
      </WindowChrome>
      <div className="grid grid-cols-[1fr] divide-y divide-line bg-bg-inset sm:grid-cols-[7rem_1fr_7rem] sm:divide-x sm:divide-y-0">
        <div className="hidden space-y-1 p-3 sm:block">
          <p className="t-label mb-2 text-ink-3">Layers</p>
          {layers.map((layer, i) => (
            <div
              key={layer}
              className={
                'rounded px-2 py-1 text-xs ' +
                (i === 1 ? 'bg-accent-soft text-ink-1' : 'text-ink-3')
              }
            >
              {layer}
            </div>
          ))}
        </div>
        <div className="flex items-center justify-center p-4 sm:p-5">
          <div className="aspect-video w-full max-w-xs rounded-md border border-line bg-bg-raised p-4 text-center">
            <div className="font-display text-base font-semibold text-ink-1">Welcome.</div>
            <div className="tnum mt-1 text-xs text-ink-2">Open until 22:00</div>
          </div>
        </div>
        <div className="hidden space-y-1.5 p-3 sm:block">
          <p className="t-label mb-2 text-ink-3">Properties</p>
          {properties.map((prop) => (
            <div
              key={prop.label}
              className="flex items-baseline justify-between rounded border border-line bg-bg-raised px-2 py-1 text-xs"
            >
              <span className="text-ink-3">{prop.label}</span>
              <span className="tnum text-ink-1">{prop.value}</span>
            </div>
          ))}
          <div className="flex items-baseline justify-between rounded border border-line bg-bg-raised px-2 py-1 text-xs text-ink-3">
            Color · #fff
          </div>
        </div>
      </div>
    </div>
  );
}
