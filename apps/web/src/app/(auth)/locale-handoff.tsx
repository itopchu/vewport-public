'use client';

import { useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { setLocaleAction } from '@/i18n/actions';
import { isLocale } from '@/i18n/routing';

/**
 * LocaleHandoff — seeds the dashboard locale cookie from a `?lng=` query param
 * before the dashboard renders.
 *
 * The marketing site lives on a different host (vewport.com) and writes a
 * different cookie (`NEXT_LOCALE`, host-only) than the dashboard
 * (app.vewport.com, `vewport.locale`). A visitor who picks Turkish on the
 * marketing site and clicks a sign-in / sign-up CTA would otherwise land here
 * with no `vewport.locale` cookie and see the English welcome/tour. The
 * marketing CTA appends `?lng=<locale>`; this render-less gate consumes it on
 * the auth pages and persists the choice via the EXISTING `setLocaleAction`, so
 * the cookie is set before the user reaches the dashboard.
 *
 * Idempotent: it fires once per mount (guarded by a ref) and silently no-ops on
 * a missing/invalid `lng` — `setLocaleAction` itself also rejects unknown
 * locales, so a junk param can never throw. We deliberately do NOT call
 * `router.refresh()` (ST-12): `setLocaleAction`'s `revalidatePath` is the sole
 * switch, and the auth page is about to navigate to the dashboard anyway.
 */
export function LocaleHandoff(): null {
  const searchParams = useSearchParams();
  const lng = searchParams.get('lng');
  const appliedRef = useRef(false);

  useEffect(() => {
    if (appliedRef.current) return;
    if (!isLocale(lng)) return;
    appliedRef.current = true;
    void setLocaleAction(lng);
  }, [lng]);

  return null;
}
