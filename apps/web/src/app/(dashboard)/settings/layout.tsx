import type { ReactNode } from 'react';
import { SettingsNav } from '@/components/settings/SettingsNav';

/**
 * Settings shell. Previously every preference lived on one long page behind
 * an in-page anchor nav; it's now split into categorized sub-routes
 * (`/settings`, `/settings/organization`, …). This layout renders the
 * persistent section rail and hosts the active sub-page, so navigating
 * between categories swaps only the content column — the rail stays put.
 */
export default function SettingsLayout({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="mx-auto grid max-w-[72rem] grid-cols-1 gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <SettingsNav />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
