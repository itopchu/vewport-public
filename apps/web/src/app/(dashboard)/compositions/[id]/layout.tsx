'use client';

import type { ReactNode } from 'react';

interface ComposerRouteLayoutProps {
  children: ReactNode;
}

/**
 * The composition editor fills the area below the topbar, identically to
 * the designer (see `designs/[id]/layout.tsx`). The negative margin claws
 * back the dashboard's content padding so the canvas isn't boxed in by a
 * wasted gutter, and the height is pinned so the editor's own panes scroll
 * internally instead of the page.
 */
export default function ComposerRouteLayout({
  children,
}: ComposerRouteLayoutProps): JSX.Element {
  return (
    <div className="-m-3 sm:-m-4 md:-m-6 lg:-m-8 h-[calc(100dvh-3.5rem-var(--safe-top))] overflow-hidden">
      {children}
    </div>
  );
}
