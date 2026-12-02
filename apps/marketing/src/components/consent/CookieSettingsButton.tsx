'use client';

import { requestConsentReopen } from '@/lib/consent';

interface CookieSettingsButtonProps {
  label: string;
}

/**
 * Footer entry point for changing a stored consent choice — reopens the
 * ConsentBanner with preferences showing. Withdrawing consent must be as
 * easy as giving it (GDPR Art. 7(3)), so this lives on every page.
 */
export function CookieSettingsButton({ label }: CookieSettingsButtonProps): JSX.Element {
  return (
    <button
      type="button"
      onClick={() => requestConsentReopen()}
      className="link-underline inline-flex items-center text-sm text-ink-2 transition-colors hover:text-ink-1 max-lg:min-h-11"
    >
      {label}
    </button>
  );
}
