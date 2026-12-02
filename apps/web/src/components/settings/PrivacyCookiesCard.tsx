'use client';

import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  readConsentCookie,
  writeConsentCookie,
  type ConsentState,
} from '@/lib/consent';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shared/card';
import { Switch } from '@/components/shared/switch';

/**
 * In-app privacy & cookies control (Settings → Privacy). Lets a user who
 * signed up directly on app.vewport.com — never having seen the marketing
 * banner — make and change their analytics/marketing consent choice. Writes
 * the SAME `vewport.consent` cookie the banner uses (one choice governs both
 * surfaces), and AnalyticsProvider re-applies opt-in/out live via
 * CONSENT_CHANGE_EVENT. Essential cookies (your session) are not optional and
 * are stated as such, not offered as a toggle.
 */
export function PrivacyCookiesCard(): JSX.Element {
  const t = useTranslations('settings.privacy');
  // Default to the privacy-first denied state until the cookie is read on the
  // client (avoids an SSR/client mismatch).
  const [state, setState] = useState<ConsentState>({
    analytics: false,
    marketing: false,
  });

  useEffect(() => {
    const stored = readConsentCookie();
    if (stored) setState(stored);
  }, []);

  const update = (next: ConsentState): void => {
    setState(next);
    writeConsentCookie(next);
  };

  return (
    <Card data-testid="privacy-cookies-card">
      <CardHeader>
        <div className="flex items-start gap-3">
          <ShieldCheck
            className="mt-0.5 h-6 w-6 shrink-0 text-[var(--accent)]"
            aria-hidden
          />
          <div>
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border rounded-md border border-border">
          <li className="flex items-start justify-between gap-4 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-text-primary">
                {t('analytics.label')}
              </p>
              <p className="text-xs text-text-secondary">
                {t('analytics.description')}
              </p>
            </div>
            <Switch
              checked={state.analytics}
              onCheckedChange={(v) => update({ ...state, analytics: v })}
              label={t('analytics.label')}
            />
          </li>
          <li className="flex items-start justify-between gap-4 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-text-primary">
                {t('marketing.label')}
              </p>
              <p className="text-xs text-text-secondary">
                {t('marketing.description')}
              </p>
            </div>
            <Switch
              checked={state.marketing}
              onCheckedChange={(v) => update({ ...state, marketing: v })}
              label={t('marketing.label')}
            />
          </li>
        </ul>
        <p className="mt-3 text-xs text-text-secondary">{t('essentialNote')}</p>
      </CardContent>
    </Card>
  );
}
