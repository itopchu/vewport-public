'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { COOKIE_NAME, isLocale, type Locale } from './routing';

/**
 * Persist the active dashboard locale to the cookie that
 * `src/i18n/request.ts` reads. One-year cookie so the choice sticks
 * across sessions; `path: '/'` so every dashboard route resolves to
 * the same locale; `sameSite: 'lax'` so the cookie travels on
 * top-level navigations (locale selection from the user menu is a
 * form submit / link click, both top-level).
 *
 * `revalidatePath('/', 'layout')` re-renders every page below the
 * root layout with the new locale — this server-side revalidation is
 * the sole refresh mechanism. Callers must NOT add a client
 * `router.refresh()`: that forced a redundant full dashboard re-fetch
 * + catalog re-parse on the main thread, which janked the cursor while
 * switching language (ST-12).
 *
 * Silently no-ops on unknown locales (defensive: callers come from
 * trusted UI today, but a stale client bundle could submit a removed
 * locale and we must never throw a 500 on a settings toggle).
 */
export async function setLocaleAction(locale: Locale): Promise<void> {
  if (!isLocale(locale)) return;
  const c = await cookies();
  c.set(COOKIE_NAME, locale, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
    // Production is HTTPS-only (vewport.com via Cloudflare Tunnel), so the
    // locale cookie carries `Secure` there; left off in development so it
    // still sets over plain-HTTP `localhost`.
    secure: process.env.NODE_ENV === 'production',
  });
  revalidatePath('/', 'layout');
}
