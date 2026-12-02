'use client';

import { Building2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { env } from '@/lib/env';
import type { AuthProviders } from '@/lib/auth-api';

/**
 * The federated sign-in buttons shared by the login and register pages. Each
 * button only renders when the api reports its provider configured
 * (`GET /auth/providers`), so a deployment without (say) Apple wired up never
 * shows a dead button. Clicking a button hands the browser to
 * `${apiBaseUrl}/auth/<provider>`, which Passport redirects to the provider;
 * the api's callback then bounces back to `/oauth-callback` with the session.
 *
 * Returns null (no divider, nothing) when no federated provider is configured.
 */
const BUTTON_CLASS =
  'inline-flex h-10 w-full items-center justify-center gap-2 rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] px-3 text-sm font-medium text-[color:var(--text-1)] transition-colors hover:bg-[color:var(--surface-3)] hover:border-[color:var(--border-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)] focus-visible:ring-offset-[color:var(--surface-base)]';

interface FederatedAuthButtonsProps {
  providers: AuthProviders | null;
  /** Prefixes the per-button data-testid (e.g. "login" -> login-google-button). */
  testIdPrefix?: string;
}

export function FederatedAuthButtons({
  providers,
  testIdPrefix = 'login',
}: FederatedAuthButtonsProps): JSX.Element | null {
  const tShared = useTranslations('auth.shared');
  const show = Boolean(
    providers?.google ||
      providers?.apple ||
      providers?.microsoft ||
      providers?.github ||
      providers?.odoo,
  );
  if (!show) return null;

  const base = env.apiBaseUrl;

  return (
    <div className="space-y-3">
      <div className="relative my-2">
        <div className="absolute inset-0 flex items-center" aria-hidden="true">
          <div className="w-full border-t border-[color:var(--border-1)]" />
        </div>
        <div className="relative flex justify-center">
          <span className="bg-[color:var(--surface-1,var(--surface-base))] px-3 text-xs uppercase tracking-wider text-text-tertiary">
            {tShared('federated.divider')}
          </span>
        </div>
      </div>

      {providers?.google ? (
        <a
          href={base + '/auth/google'}
          data-testid={testIdPrefix + '-google-button'}
          className={BUTTON_CLASS}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path fill="#4285F4" d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" />
            <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" />
            <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" />
            <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
          </svg>
          <span>{tShared('federated.google')}</span>
        </a>
      ) : null}

      {providers?.apple ? (
        <a
          href={base + '/auth/apple'}
          data-testid={testIdPrefix + '-apple-button'}
          className={BUTTON_CLASS}
        >
          {/*
            Apple logo mark, single path rendered in `currentColor` so it
            inherits the button's text color (light in dark mode, dark in
            light mode) — no per-theme styling, no external asset.
          */}
          <svg width="16" height="16" viewBox="0 0 384 512" xmlns="http://www.w3.org/2000/svg" fill="currentColor" aria-hidden="true">
            <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
          </svg>
          <span>{tShared('federated.apple')}</span>
        </a>
      ) : null}

      {providers?.microsoft ? (
        <a
          href={base + '/auth/microsoft'}
          data-testid={testIdPrefix + '-microsoft-button'}
          className={BUTTON_CLASS}
        >
          <svg width="18" height="18" viewBox="0 0 21 21" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <rect x="1" y="1" width="9" height="9" fill="#F25022" />
            <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
            <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
            <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
          </svg>
          <span>{tShared('federated.microsoft')}</span>
        </a>
      ) : null}

      {providers?.github ? (
        <a
          href={base + '/auth/github'}
          data-testid={testIdPrefix + '-github-button'}
          className={BUTTON_CLASS}
        >
          <svg width="18" height="18" viewBox="0 0 98 96" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" className="text-[color:var(--text-1)]">
            <path fillRule="evenodd" clipRule="evenodd" d="M48.854 0C21.839 0 0 22 0 49.217c0 21.756 13.993 40.172 33.405 46.69 2.427.49 3.316-1.059 3.316-2.362 0-1.141-.08-5.052-.08-9.127-13.59 2.934-16.42-5.867-16.42-5.867-2.184-5.704-5.42-7.17-5.42-7.17-4.448-3.015.324-3.015.324-3.015 4.934.326 7.523 5.052 7.523 5.052 4.367 7.496 11.404 5.378 14.235 4.074.404-3.178 1.699-5.378 3.074-6.6-10.839-1.141-22.243-5.378-22.243-24.283 0-5.378 1.94-9.778 5.014-13.2-.485-1.222-2.184-6.275.486-13.038 0 0 4.125-1.304 13.426 5.052a46.97 46.97 0 0 1 12.214-1.63c4.125 0 8.33.571 12.213 1.63 9.302-6.356 13.427-5.052 13.427-5.052 2.67 6.763.97 11.816.485 13.038 3.155 3.422 5.015 7.822 5.015 13.2 0 18.905-11.404 23.06-22.324 24.283 1.78 1.548 3.316 4.481 3.316 9.126 0 6.6-.08 11.897-.08 13.526 0 1.304.89 2.853 3.316 2.364 19.412-6.52 33.405-24.935 33.405-46.691C97.707 22 75.788 0 48.854 0z" fill="currentColor" />
          </svg>
          <span>{tShared('federated.github')}</span>
        </a>
      ) : null}

      {providers?.odoo ? (
        <a
          href={base + '/auth/odoo'}
          data-testid={testIdPrefix + '-odoo-button'}
          className={BUTTON_CLASS}
        >
          <Building2 className="h-[1.125rem] w-[1.125rem] text-[#714B67]" aria-hidden="true" />
          <span>{tShared('federated.odoo')}</span>
        </a>
      ) : null}
    </div>
  );
}
