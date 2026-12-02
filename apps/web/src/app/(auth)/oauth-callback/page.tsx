'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { getMe } from '@/lib/auth-api';
import { AuthCard } from '@/components/layout/auth-card';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

/**
 * Federated SSO landing page. Hit by the api after a successful OAuth
 * callback (Odoo, and eventually Google / GitHub / Microsoft). The api
 * encodes the session into the URL fragment — we never put tokens in
 * the query string because the fragment doesn't get logged or sent as
 * a Referer to third-party assets the page may load.
 *
 * Fragment shape:
 *   #accessToken=...&refreshToken=...
 *   &accessTokenExpiresAt=...&refreshTokenExpiresAt=...
 *   &provider=odoo
 *
 * On success we hydrate the auth store with the tokens, then call
 * /auth/me to fill in the user + organizations the api didn't put in
 * the fragment, then redirect to /dashboard.
 */
export default function OAuthCallbackPage(): JSX.Element {
  const router = useRouter();
  const t = useTranslations('auth.oauthCallback');
  const updateTokens = useAuthStore((state) => state.updateTokens);
  const setUser = useAuthStore((state) => state.setUser);
  const setOrganizations = useAuthStore((state) => state.setOrganizations);
  const clear = useAuthStore((state) => state.clear);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function complete(): Promise<void> {
      const fragment = typeof window !== 'undefined' ? window.location.hash.slice(1) : '';
      if (!fragment) {
        setError(t('errorMissingFragment'));
        return;
      }

      const params = new URLSearchParams(fragment);
      const accessToken = params.get('accessToken');
      const refreshToken = params.get('refreshToken');
      const accessTokenExpiresAt = params.get('accessTokenExpiresAt');
      const refreshTokenExpiresAt = params.get('refreshTokenExpiresAt');

      if (!accessToken || !refreshToken || !accessTokenExpiresAt || !refreshTokenExpiresAt) {
        setError(t('errorIncompleteFragment'));
        return;
      }

      // Wipe the fragment from the address bar before anyone screenshots
      // the page — tokens are sensitive.
      try {
        window.history.replaceState(null, '', window.location.pathname);
      } catch {
        // Older browsers may throw; ignore.
      }

      // Seed tokens so the api-client's Authorization header attaches,
      // then fetch the user + orgs the api didn't put in the fragment.
      updateTokens({
        accessToken,
        refreshToken,
        accessTokenExpiresAt,
        refreshTokenExpiresAt,
      });

      try {
        const profile = await getMe();
        if (cancelled) return;
        setUser(profile.user);
        setOrganizations(profile.organizations);
        // A brand-new federated account has no local password yet — Vewport
        // keeps no OAuth-only accounts, so finish the sign-up at /set-password.
        router.replace(profile.user.mustSetPassword ? '/set-password' : '/dashboard');
      } catch (err: unknown) {
        if (cancelled) return;
        clear();
        const message = err instanceof Error ? err.message : t('errorProfileLoadFallback');
        setError(message);
      }
    }

    void complete();
    return () => {
      cancelled = true;
    };
  }, [router, updateTokens, setUser, setOrganizations, clear, t]);

  return (
    <AuthCard
      title={t('title')}
      description={t('description')}
    >
      {error ? (
        <div className="space-y-4">
          <Alert variant="error" title={t('alertError')}>
            {error}
          </Alert>
          <button
            type="button"
            onClick={() => router.replace('/login')}
            className="text-sm text-accent-text hover:underline"
          >
            {t('btnBack')}
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-center gap-3 py-6 text-sm text-text-tertiary">
          <LoadingSpinner size={18} />
          <span>{t('progressLabel')}</span>
        </div>
      )}
    </AuthCard>
  );
}
