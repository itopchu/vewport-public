'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { isTotpChallenge } from '@vewport/shared-types';
import { getAuthProviders, login, type AuthProviders } from '@/lib/auth-api';
import { TOTP_CHALLENGE_STORAGE_KEY } from '@/lib/totp-challenge';
import { ApiError } from '@/lib/api-client';
import { env } from '@/lib/env';
import { formatErrorMessage } from '@/lib/utils';
import { FederatedAuthButtons } from '@/components/auth/FederatedAuthButtons';
import { LocaleHandoff } from '../locale-handoff';
import { AuthCard } from '@/components/layout/auth-card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { PasswordInput } from '@/components/shared/PasswordInput';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

function resolveRedirect(target: string | null): string {
  if (!target) return '/dashboard';
  if (!target.startsWith('/') || target.startsWith('//')) return '/dashboard';
  return target;
}

export default function LoginPage(): JSX.Element {
  const router = useRouter();
  const searchParams = useSearchParams();
  const t = useTranslations('auth.login');
  const tShared = useTranslations('auth.shared');
  const accessToken = useAuthStore((state) => state.accessToken);
  const setSession = useAuthStore((state) => state.setSession);

  const [formError, setFormError] = useState<string | null>(null);
  const [providers, setProviders] = useState<AuthProviders | null>(null);
  // SAML SSO is per-organization, so unlike the OAuth buttons it cannot
  // be a single fixed link — the user first identifies their org by
  // slug. The panel is collapsed until the user opts into SSO.
  const [ssoOpen, setSsoOpen] = useState(false);
  const [ssoSlug, setSsoSlug] = useState('');

  const redirectTo = resolveRedirect(searchParams.get('redirect'));

  // OAuth callbacks redirect failed sign-ins back to /login?provider=...&error=...
  // so we can surface a useful message instead of silently dropping the user.
  useEffect(() => {
    const oauthError = searchParams.get('error');
    if (oauthError) {
      const provider = searchParams.get('provider');
      const label = provider && provider.length > 0
        ? provider.charAt(0).toUpperCase() + provider.slice(1)
        : t('oauthProviderFallback');
      setFormError(t('oauthError', { provider: label, error: oauthError }));
    }
  }, [searchParams, t]);

  useEffect(() => {
    if (accessToken) {
      router.replace(redirectTo);
    }
  }, [accessToken, redirectTo, router]);

  // Pull which federated providers the api has wired up. The login page
  // only renders buttons whose providers are configured — keeps a SaaS
  // deployment without Odoo from showing a dead "Sign in with Odoo" link.
  useEffect(() => {
    let cancelled = false;
    getAuthProviders()
      .then((data) => {
        if (!cancelled) setProviders(data);
      })
      .catch(() => {
        // Endpoint missing or unreachable — fall back to local-only.
        if (!cancelled) setProviders({ local: true });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loginSchema = useMemo(
    () =>
      z.object({
        email: z
          .string()
          .min(1, tShared('validation.emailRequired'))
          .email(tShared('validation.emailInvalid')),
        password: z.string().min(1, t('validationPasswordRequired')),
      }),
    [t, tShared],
  );

  type LoginFormValues = z.infer<typeof loginSchema>;

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({
    mode: 'onTouched',
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const result = await login({ email: values.email, password: values.password });
      if (isTotpChallenge(result)) {
        // Park the short-lived challenge token out of the URL and hand
        // off to the 2FA step; the session is issued only after verify.
        window.sessionStorage.setItem(
          TOTP_CHALLENGE_STORAGE_KEY,
          result.challengeToken,
        );
        router.replace('/2fa-verify?redirect=' + encodeURIComponent(redirectTo));
        return;
      }
      setSession(result);
      router.replace(redirectTo);
    } catch (error: unknown) {
      const message = error instanceof ApiError ? error.message : formatErrorMessage(error);
      setFormError(message);
    }
  });

  // Slugs are lowercase a-z, 0-9 and hyphens (see api `slugify`).
  const normalizedSsoSlug = ssoSlug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');

  /**
   * Sends the browser to the org's SP-initiated SAML login endpoint.
   * A full-page navigation (not a fetch) — the API responds with a
   * redirect to the IdP, which the browser must follow itself.
   */
  const startSamlLogin = (): void => {
    if (!normalizedSsoSlug) return;
    window.location.href =
      env.apiBaseUrl + '/auth/saml/' + encodeURIComponent(normalizedSsoSlug) + '/login';
  };

  return (
    <AuthCard
      title={t('title')}
      description={t('description')}
      footer={
        <>
          {t('footerNoAccount')}{' '}
          <Link href="/register" className="text-accent-text hover:underline">
            {t('footerLinkSignup')}
          </Link>
        </>
      }
    >
      {/* Seed the dashboard locale cookie from a marketing CTA's `?lng=`. */}
      <LocaleHandoff />
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError ? (
          <Alert variant="error" title={t('alertError')}>
            {formError}
          </Alert>
        ) : null}

        <FormField label={tShared('emailLabel')} error={errors.email?.message} required>
          {(fieldProps) => (
            <Input
              {...fieldProps}
              type="email"
              autoComplete="email"
              placeholder={tShared('emailPlaceholder')}
              error={Boolean(errors.email)}
              {...register('email')}
            />
          )}
        </FormField>

        <FormField label={tShared('passwordLabel')} error={errors.password?.message} required>
          {(fieldProps) => (
            <PasswordInput
              {...fieldProps}
              autoComplete="current-password"
              placeholder={tShared('passwordEnterPlaceholder')}
              showLabel={tShared('showPasswordAria')}
              hideLabel={tShared('hidePasswordAria')}
              error={Boolean(errors.password)}
              {...register('password')}
            />
          )}
        </FormField>

        <div className="flex justify-end">
          <Link
            href="/forgot-password"
            // Standalone CTA in its own row (not a link inside a sentence, the
            // way the "Sign up" footer link is), so the 44px floor applies
            // below `lg` (MOBILE.md §3). It measured 152x21.
            className="inline-flex items-center text-sm text-accent-text hover:underline max-lg:min-h-11"
          >
            {t('linkForgot')}
          </Link>
        </div>

        <Button type="submit" variant="primary" size="md" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? (
            <>
              <LoadingSpinner size={16} />
              <span>{t('btnSubmitting')}</span>
            </>
          ) : (
            t('btnSubmit')
          )}
        </Button>

        <FederatedAuthButtons providers={providers} testIdPrefix="login" />

        {/*
          Enterprise SAML SSO. Per-organization, so it cannot be a fixed
          link — the user identifies their org by slug first. The panel
          is offered to everyone WHEN the SAML feature is lit
          (env.samlEnabled — dark by default; a deployment cannot know
          up-front which orgs have SAML configured, so there is no
          per-org gate here); an org without a connection just gets a
          clean error after the redirect.
        */}
        {env.samlEnabled && (!ssoOpen ? (
          <button
            type="button"
            onClick={() => setSsoOpen(true)}
            data-testid="login-sso-toggle"
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] px-3 text-sm font-medium text-[color:var(--text-1)] transition-colors hover:bg-[color:var(--surface-3)] hover:border-[color:var(--border-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)] focus-visible:ring-offset-[color:var(--surface-base)]"
          >
            <KeyRound className="h-[1.125rem] w-[1.125rem]" aria-hidden="true" />
            <span>{t('sso.button')}</span>
          </button>
        ) : (
          <div
            className="space-y-2 rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] p-3"
            data-testid="login-sso-panel"
          >
            <FormField label={t('sso.slugLabel')} hint={t('sso.slugHint')}>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="text"
                  inputMode="text"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={t('sso.slugPlaceholder')}
                  value={ssoSlug}
                  onChange={(e) => setSsoSlug(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      startSamlLogin();
                    }
                  }}
                  data-testid="login-sso-slug-input"
                />
              )}
            </FormField>
            <Button
              type="button"
              variant="primary"
              size="md"
              className="w-full"
              onClick={startSamlLogin}
              disabled={!normalizedSsoSlug}
              data-testid="login-sso-continue"
            >
              {t('sso.continue')}
            </Button>
          </div>
        ))}
      </form>
    </AuthCard>
  );
}
