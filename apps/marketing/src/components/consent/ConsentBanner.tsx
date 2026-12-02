'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  hasChosen,
  onConsentReopenRequest,
  readConsent,
  writeConsent,
  type ConsentState,
} from '@/lib/consent';
import { localizedHref, type Locale } from '@/lib/i18n';

/** The translated strings this banner needs (one `consent` block per locale). */
export interface ConsentCopy {
  title: string;
  body: string;
  acceptAll: string;
  decline: string;
  preferences: string;
  save: string;
  privacyLink: string;
  cookiesLink: string;
  categories: {
    analyticsLabel: string;
    analyticsDesc: string;
    marketingLabel: string;
    marketingDesc: string;
  };
}

interface ConsentBannerProps {
  locale: Locale;
  copy: ConsentCopy;
}

/**
 * Privacy-first consent banner.
 *
 *  - Hidden until mounted on the client AND no choice has been stored yet
 *    (prevents an SSR flash and never re-asks a visitor who already chose).
 *  - Accept and Decline are visually EQUAL weight — no dark pattern that
 *    nudges acceptance. Nothing is pre-ticked in Preferences.
 *  - Declining stores `{analytics:false, marketing:false}` so the choice is
 *    remembered and the banner stays gone.
 */
export function ConsentBanner({ locale, copy }: ConsentBannerProps): JSX.Element | null {
  const [visible, setVisible] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const [draft, setDraft] = useState<ConsentState>({ analytics: false, marketing: false });

  useEffect(() => {
    if (!hasChosen()) setVisible(true);
    // Footer "Cookie settings" → reopen with the stored choice pre-filled
    // and the preference toggles already showing (a returning visitor came
    // to CHANGE something, not to re-read the pitch).
    return onConsentReopenRequest(() => {
      const stored = readConsent();
      if (stored) setDraft(stored);
      setShowPrefs(true);
      setVisible(true);
    });
  }, []);

  if (!visible) return null;

  const choose = (state: ConsentState): void => {
    writeConsent(state);
    setVisible(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label={copy.title}
      className="fixed inset-x-0 bottom-0 z-50 px-4 pb-4 sm:px-6 sm:pb-6"
    >
      <div className="mx-auto max-w-2xl rounded-xl border border-line bg-bg-elevated p-5 shadow-lg backdrop-blur sm:p-6">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-accent-fg" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-ink-1">{copy.title}</h2>
            <p className="mt-1 text-sm leading-relaxed text-ink-3">
              {copy.body}{' '}
              <Link
                href={localizedHref(locale, '/privacy')}
                className="link-underline text-ink-2 hover:text-ink-1"
              >
                {copy.privacyLink}
              </Link>
              {' · '}
              <Link
                href={localizedHref(locale, '/cookie-policy')}
                className="link-underline text-ink-2 hover:text-ink-1"
              >
                {copy.cookiesLink}
              </Link>
            </p>
          </div>
        </div>

        {showPrefs && (
          <fieldset className="mt-4 space-y-3 rounded-lg border border-line bg-bg-inset p-4">
            <legend className="sr-only">{copy.preferences}</legend>
            <ToggleRow
              label={copy.categories.analyticsLabel}
              desc={copy.categories.analyticsDesc}
              checked={draft.analytics}
              onChange={(v) => setDraft((d) => ({ ...d, analytics: v }))}
            />
            <ToggleRow
              label={copy.categories.marketingLabel}
              desc={copy.categories.marketingDesc}
              checked={draft.marketing}
              onChange={(v) => setDraft((d) => ({ ...d, marketing: v }))}
            />
          </fieldset>
        )}

        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-end">
          {showPrefs ? (
            <button
              type="button"
              onClick={() => choose(draft)}
              className="inline-flex h-10 items-center justify-center rounded-md bg-accent px-4 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
            >
              {copy.save}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setShowPrefs(true)}
                className="inline-flex h-10 items-center justify-center rounded-md px-4 text-sm font-medium text-ink-2 transition-colors hover:bg-bg-subtle hover:text-ink-1"
              >
                {copy.preferences}
              </button>
              <button
                type="button"
                onClick={() => choose({ analytics: false, marketing: false })}
                className="inline-flex h-10 items-center justify-center rounded-md border border-line px-4 text-sm font-medium text-ink-1 transition-colors hover:border-line-strong hover:bg-bg-subtle"
              >
                {copy.decline}
              </button>
              <button
                type="button"
                onClick={() => choose({ analytics: true, marketing: true })}
                className="inline-flex h-10 items-center justify-center rounded-md bg-accent px-4 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
              >
                {copy.acceptAll}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface ToggleRowProps {
  label: string;
  desc: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}

function ToggleRow({ label, desc, checked, onChange }: ToggleRowProps): JSX.Element {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-line bg-bg-base text-accent focus:ring-2 focus:ring-accent-ring"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink-1">{label}</span>
        <span className="block text-xs leading-relaxed text-ink-3">{desc}</span>
      </span>
    </label>
  );
}
