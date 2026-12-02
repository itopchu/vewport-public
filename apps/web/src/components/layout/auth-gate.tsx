'use client';

import { useEffect, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuthStore } from '@/stores/authStore';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

interface AuthGateProps {
  children: ReactNode;
}

export function AuthGate({ children }: AuthGateProps): JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const hydrated = useAuthStore((state) => state.hydrated);
  const accessToken = useAuthStore((state) => state.accessToken);
  // A federated (Google/Apple) account that hasn't chosen a local password yet
  // is gated out of the whole dashboard until it does — Vewport keeps no
  // OAuth-only accounts. /set-password lives in the (auth) group (outside this
  // gate), so the redirect can't loop.
  const mustSetPassword = useAuthStore((state) => state.user?.mustSetPassword ?? false);
  // ADR 196 — an unproven mailbox is gated the same way: every dashboard entry
  // path (login, register, OAuth callback, invite accept) funnels through this
  // gate, and TenantGuard refuses mutations server-side so the redirect is UX,
  // not the security boundary. /verify-email/pending also lives in the (auth)
  // group, so the redirect can't loop. Password first: a mustSetPassword
  // account is always emailVerified (OAuth adoption/creation guarantees it).
  const emailVerified = useAuthStore((state) => state.user?.emailVerified ?? true);

  useEffect(() => {
    if (!hydrated) return;
    if (!accessToken) {
      // Preserve the QUERY too — deep links like /claim?code=XXXXXX must
      // survive the login round-trip (the login page's resolveRedirect only
      // requires a '/'-rooted target, which path+query still is).
      const qs = searchParams?.toString() ?? '';
      const target = (pathname ?? '/dashboard') + (qs ? `?${qs}` : '');
      router.replace(`/login?redirect=${encodeURIComponent(target)}`);
      return;
    }
    if (mustSetPassword) {
      router.replace('/set-password');
      return;
    }
    if (!emailVerified) {
      router.replace('/verify-email/pending');
    }
  }, [hydrated, accessToken, mustSetPassword, emailVerified, pathname, searchParams, router]);

  if (!hydrated || !accessToken || mustSetPassword || !emailVerified) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LoadingSpinner label="Loading…" />
      </div>
    );
  }

  return <>{children}</>;
}
