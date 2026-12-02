'use client';

import { useEffect } from 'react';
import { useBreadcrumbStore } from '@/stores/breadcrumbStore';

/**
 * Detail-page hook. Once a record loads (e.g. design.name, screen.name,
 * recording.name), call this with the resolved label. Two effects:
 *   1. The Topbar breadcrumb shows the real name instead of the generic
 *      singular ("Designs > Demo Design" instead of "Designs > Design").
 *   2. The browser tab title shows "<name> · Vewport" so users
 *      with multiple tabs can tell them apart at a glance. We use the
 *      same `%s · Vewport` template the root layout's metadata
 *      already declares, so this matches the rest of the app.
 *
 * Both effects revert on unmount, so navigating away resets state
 * cleanly.
 *
 * `crumbHref` says WHICH crumb the label belongs to. Omit it on a leaf detail
 * page that owns its whole route — the label then lands on the deepest crumb,
 * as it always has. Pass the identifier crumb's href when the hook is called
 * from a LAYOUT that stays mounted while deeper segments render below it
 * (screens/[id]): there the deepest crumb is a section name, and overriding it
 * would hide the section and repeat the record name.
 */
const TITLE_SUFFIX = ' · Vewport';
const FALLBACK_TITLE = 'Vewport';

export function useBreadcrumbLabel(
  label: string | null | undefined,
  crumbHref?: string | null,
): void {
  const set = useBreadcrumbStore((s) => s.setCrumbOverride);
  useEffect(() => {
    const trimmed = label && label.length > 0 ? label : null;
    set(trimmed ? { href: crumbHref ?? null, label: trimmed } : null);
    const previousTitle = typeof document !== 'undefined' ? document.title : '';
    if (typeof document !== 'undefined') {
      document.title = trimmed ? trimmed + TITLE_SUFFIX : FALLBACK_TITLE;
    }
    return () => {
      set(null);
      if (typeof document !== 'undefined') {
        document.title = previousTitle;
      }
    };
  }, [label, crumbHref, set]);
}
