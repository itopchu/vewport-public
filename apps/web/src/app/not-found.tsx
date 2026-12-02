import { cookies } from 'next/headers';
import Link from 'next/link';
import { Button } from '@/components/shared/button';
import { COOKIE_NAME } from '@/i18n/routing';
import { getBoundaryMessages } from '@/i18n/boundary-messages';

/**
 * Root 404 boundary. Renders for unmatched routes — it is reachable
 * outside a guaranteed `NextIntlClientProvider`, so it localises itself
 * from the cookie-pinned locale (`COOKIE_NAME`) via the provider-free
 * `boundary-messages` bundle rather than `useTranslations`. An unknown or
 * missing cookie falls back to English; the read never throws.
 */
export default async function NotFound(): Promise<JSX.Element> {
  const store = await cookies();
  const t = getBoundaryMessages(store.get(COOKIE_NAME)?.value).notFound;

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="max-w-md text-center">
        <p className="font-mono text-sm text-accent-text">{t.eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl font-bold">{t.title}</h1>
        <p className="mt-2 text-sm text-text-secondary">{t.description}</p>
        <div className="mt-6">
          <Button asChild variant="primary">
            <Link href="/dashboard">{t.goToDashboard}</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
