import { redirect } from 'next/navigation';

/**
 * Legacy standalone API-keys route. API key management now lives in the
 * consolidated **Developer** settings sub-page alongside webhooks, so this
 * route permanently redirects there — keeping older deep links valid.
 */
export default function ApiKeysSettingsPage(): never {
  redirect('/settings/developer');
}
