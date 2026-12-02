import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { env } from '@/lib/env';

export default function AuthLayout({ children }: { children: ReactNode }): JSX.Element {
  // Strip the scheme so the label reads as the bare domain (vewport.com).
  const marketingLabel = env.marketingUrl.replace(/^https?:\/\//, '');
  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-bg-primary">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-hero"
      />
      {/* Back to the public marketing site. A normal <a> (not next/link) so it
          crosses the origin boundary app/admin.vewport.com -> vewport.com. */}
      <a
        href={env.marketingUrl}
        // A standalone nav target, not a link inside a sentence, so the 44px
        // floor applies below `lg` (MOBILE.md §3). It measured 143x33.
        className="absolute left-4 top-4 z-20 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary max-lg:min-h-11 sm:left-6 sm:top-6"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        {marketingLabel}
      </a>
      <div className="relative z-10 flex min-h-screen w-full items-center justify-center px-4 py-12 sm:px-6 lg:px-8">
        {children}
      </div>
    </div>
  );
}
