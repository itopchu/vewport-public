'use client';

import type { ReactNode } from 'react';

interface DesignerRouteLayoutProps {
  children: ReactNode;
}

export default function DesignerRouteLayout({
  children,
}: DesignerRouteLayoutProps): JSX.Element {
  return (
    <div className="-m-3 sm:-m-4 md:-m-6 lg:-m-8 h-[calc(100dvh-3.5rem-var(--safe-top))] overflow-hidden">
      {children}
    </div>
  );
}
