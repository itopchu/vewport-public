import Link from 'next/link';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { SectionHead } from '@/components/v3/SectionHead';
import { buttonVariants } from '@/components/v3/button-variants';
import { siteConfig } from '@/lib/site-config';
import { getMessages, localizedHref } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';

/**
 * Friendly per-locale 404 body. Each `app/<locale>/not-found.tsx`
 * imports this and passes its own locale so the chrome strings
 * render in the visitor's language.
 *
 * Returns HTTP 404 automatically because it's the not-found render
 * for an App-Router segment — useful for SEO so Google does not
 * index our "coming soon" stub as a real page.
 *
 * v3 "clean, type-led": a centered SectionHead headline (one of the two
 * places centered type is allowed), token-styled buttonVariants links, and a
 * plain working-pages list. No decorative icons, no aurora outside the hero.
 */
export function LocaleNotFoundBody({ locale }: { locale: Locale }): JSX.Element {
  const messages = getMessages(locale);
  return (
    <>
      <Header locale={locale} />
      <main id="main">
        <section className="bg-aurora">
          <div className="mx-auto max-w-3xl px-4 py-12 text-center sm:px-6 sm:py-16 lg:px-8 lg:py-24">
            <SectionHead
              align="center"
              eyebrow="404 — page not found"
              title="That page is not here yet."
              lead={
                <>
                  You may have followed a stale link, or this page is part of a
                  section we have not built yet. {siteConfig.name} is in public
                  beta and the footer points at routes that will ship soon.
                </>
              }
            />

            <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row sm:gap-4">
              <Link
                href={localizedHref(locale, '/')}
                className={buttonVariants({ variant: 'primary', size: 'lg', className: 'w-full sm:w-auto' })}
              >
                Back to home
              </Link>
              <Link
                href={localizedHref(locale, '/pricing')}
                className={buttonVariants({ variant: 'secondary', size: 'lg', className: 'w-full sm:w-auto' })}
              >
                See pricing
              </Link>
            </div>

            <div className="mx-auto mt-12 max-w-md text-left">
              <p className="t-label text-accent-fg">Working pages</p>
              <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm text-ink-2">
                <li>
                  <Link href={localizedHref(locale, '/')} className="link-underline hover:text-ink-1">
                    Home
                  </Link>
                </li>
                <li>
                  <Link href={localizedHref(locale, '/features')} className="link-underline hover:text-ink-1">
                    {messages.chrome.nav.features}
                  </Link>
                </li>
                <li>
                  <Link href={localizedHref(locale, '/pricing')} className="link-underline hover:text-ink-1">
                    {messages.chrome.nav.pricing}
                  </Link>
                </li>
                <li>
                  <Link href={localizedHref(locale, '/customers')} className="link-underline hover:text-ink-1">
                    {messages.chrome.nav.customers}
                  </Link>
                </li>
              </ul>
            </div>
          </div>
        </section>
      </main>
      <Footer locale={locale} />
    </>
  );
}
