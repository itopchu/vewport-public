'use client';

import { useEffect, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Moon, Sun } from 'lucide-react';
import { useAdminAuthStore } from '@/stores/adminAuthStore';
import { useUIStore } from '@/stores/uiStore';
import { AdminUserMenu } from '@/components/layout/admin-user-menu';
import { VewportMark } from '@/components/brand/vewport-mark';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

/**
 * Platform-owner console shell — a DELIBERATELY separate surface from the
 * tenant dashboard `(dashboard)` layout. No tenant sidebar, org switcher,
 * onboarding, tours, billing nudges, or screen sockets: this is the staff
 * view, not a customer's workspace. It is served on its own
 * `admin.vewport.com` host (the middleware routes that host here) but also
 * works at `/admin` on any host so access never depends on DNS landing first.
 *
 * Auth here is a SEPARATE identity ({@link useAdminAuthStore}, persisted under
 * `vewport.admin.auth`), not the tenant session — which is why the console no
 * longer bounces to the tenant `/login`. The gate:
 *   - `/admin/login` + `/admin/setup-2fa` render WITHOUT the session gate (so
 *     they're reachable), centered like the tenant auth pages.
 *   - otherwise: not hydrated → spinner; no admin session → `/admin/login`;
 *     `mustEnrollTotp` → `/admin/setup-2fa`; else the console shell.
 *
 * Every backing endpoint is gated server-side by the admin JWT guard
 * (`aud: 'vewport-admin'`); this client gate is the presentational layer that
 * keeps an unauthenticated visitor from flashing the console.
 */
const AUTH_PATHS = new Set<string>(['/admin/login', '/admin/setup-2fa']);

export default function AdminLayout({ children }: { children: ReactNode }): JSX.Element {
  const pathname = usePathname();
  const isAuthPath = pathname !== null && AUTH_PATHS.has(pathname);

  if (isAuthPath) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg-primary px-4 py-10 text-text-primary">
        {children}
      </div>
    );
  }

  return <AdminGate>{children}</AdminGate>;
}

function AdminGate({ children }: { children: ReactNode }): JSX.Element {
  const router = useRouter();
  const hydrated = useAdminAuthStore((s) => s.hydrated);
  const accessToken = useAdminAuthStore((s) => s.accessToken);
  const mustEnrollTotp = useAdminAuthStore((s) => s.mustEnrollTotp);

  const uiHydrated = useUIStore((s) => s.hydrated);
  const toggleTheme = useUIStore((s) => s.toggleTheme);
  const theme = useUIStore((s) => s.theme);

  useEffect(() => {
    if (!hydrated) return;
    if (!accessToken) {
      router.replace('/admin/login');
      return;
    }
    if (mustEnrollTotp) {
      router.replace('/admin/setup-2fa');
    }
  }, [hydrated, accessToken, mustEnrollTotp, router]);

  if (!hydrated || !accessToken || mustEnrollTotp) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg-primary">
        <LoadingSpinner label="Loading…" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-bg-primary text-text-primary">
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-border bg-bg-secondary px-4 sm:px-6">
        <div className="flex items-center gap-2.5">
          <VewportMark title="Vewport" className="h-7 w-7" />
          <span className="font-display text-sm font-semibold">Vewport</span>
          <span className="rounded-full border border-border bg-bg-tertiary px-2 py-0.5 text-2xs font-medium uppercase tracking-wider text-text-secondary">
            Platform admin
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {/* `max-lg:h-11 max-lg:w-11` is the repo idiom for the 44px touch
              floor (MOBILE.md §3): it lifts the target on touch viewports and
              leaves pointer density at 36px. */}
          <button
            type="button"
            onClick={() => toggleTheme()}
            aria-label={
              theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
            }
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary max-lg:h-11 max-lg:w-11"
          >
            {uiHydrated && theme === 'light' ? (
              <Moon className="h-[1.125rem] w-[1.125rem]" aria-hidden />
            ) : (
              <Sun className="h-[1.125rem] w-[1.125rem]" aria-hidden />
            )}
          </button>
          <AdminUserMenu />
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:py-8">{children}</main>
    </div>
  );
}
