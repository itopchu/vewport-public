import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface PreviewSurfaceProps {
  title: string;
  /** Right-aligned meta line (tabular numerals), e.g. "128 assets · 5.2 GB". */
  meta?: string;
  children: ReactNode;
  className?: string;
}

/**
 * The shared outer frame + title/meta header for the feature previews. Four of
 * the five previews repeated this exact shell; their bespoke bodies (asset grid,
 * slot list, roster, bar chart) stay per-preview as children. (DesignerPreview
 * keeps the window-chrome bar instead — it's a different frame on purpose.)
 */
export function PreviewSurface({ title, meta, children, className }: PreviewSurfaceProps): JSX.Element {
  return (
    <div className={cn('overflow-hidden rounded-xl border border-line bg-bg-elevated p-4 sm:p-5', className)}>
      <div className="flex items-baseline justify-between">
        <h3 className="t-card-title text-ink-1">{title}</h3>
        {meta !== undefined && <span className="tnum text-xs text-ink-3">{meta}</span>}
      </div>
      {children}
    </div>
  );
}
