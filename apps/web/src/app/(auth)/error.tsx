'use client';

/**
 * Section-level error boundary for the `(auth)` group (login, register,
 * password reset, invite acceptance, OAuth callback — Phase 4, ADR 191).
 * Without this file a render throw on any auth screen bubbled to the root
 * `app/error.tsx`, dropping the marketing-site "back" link and the
 * gradient auth chrome from `(auth)/layout.tsx`.
 *
 * Reuses the shared `SectionError` (the `errors` i18n namespace landed in
 * the same change that added this file — see `docs/UX_PROGRAM_2026-08.md`
 * Phase 4). Unlike the dashboard/admin boundaries, `(auth)` is fully
 * localised elsewhere (the `auth` namespace), so there is no reason to fall
 * back to hardcoded English here. The default `backHref="/dashboard"`
 * would be wrong pre-login, so this points at `/` instead — the root page
 * redirects to `/dashboard` (authenticated) or `/login` (not), so the
 * default `errors.home` label ("Home") stays accurate either way.
 */
import { SectionError } from '@/components/shared/section-error';

export default function AuthError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}): JSX.Element {
  return <SectionError {...props} backHref="/" />;
}
