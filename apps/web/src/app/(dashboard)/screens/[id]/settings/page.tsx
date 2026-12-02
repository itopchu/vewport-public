'use client';

import { ScreenGeneralSettingsCard } from '@/components/screens/ScreenGeneralSettingsCard';

/**
 * Settings → General. Identity (name) and placement (site, group).
 *
 * Thin shell by design: `app/` is routing-only in this repo, so the form, its
 * schema and its save flow all live in the card component. No `generateMetadata`
 * — unlike the `/settings` sub-pages these are client components (store + RHF),
 * and the document title is already set by `useBreadcrumbLabel(screen.name)` in
 * `[id]/layout.tsx`.
 */
export default function ScreenGeneralSettingsPage(): JSX.Element {
  return (
    <div className="space-y-4">
      <ScreenGeneralSettingsCard />
    </div>
  );
}
