import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { VewportMark } from '@/components/VewportMark';
import { siteConfig } from '@/lib/site-config';
import { getMessages, localizedHref, type Locale } from '@/lib/i18n';
import { LocaleSwitcher } from '@/components/LocaleSwitcher';
import { ThemeToggle } from '@/components/ThemeToggle';
import { MobileNav } from '@/components/MobileNav';

interface HeaderProps {
  locale: Locale;
}

/**
 * Sticky site header — glass surface over a hairline divider so page
 * content scrolls under it without a hard seam.
 *
 * The inline nav links + "Sign in" show from `lg`; below that the
 * <MobileNav> hamburger carries them so the bar never overflows once
 * the theme + locale controls and the primary CTA are in.
 */
export function Header({ locale }: HeaderProps): JSX.Element {
  const messages = getMessages(locale);
  const navLinks = [
    { label: messages.chrome.nav.features, href: localizedHref(locale, '/features') },
    { label: messages.chrome.nav.pricing, href: localizedHref(locale, '/pricing') },
    { label: messages.chrome.nav.customers, href: localizedHref(locale, '/customers') },
    { label: messages.chrome.nav.docs, href: localizedHref(locale, '/docs') },
  ] as const;

  return (
    <header className="surface-glass sticky top-0 z-40 border-b border-line">
      <div className="mx-auto flex h-16 max-w-screen items-center gap-4 px-4 sm:px-6 lg:px-8">
        <Link
          href={localizedHref(locale, '/')}
          aria-label={siteConfig.name}
          className="group flex items-center gap-2 font-display text-base font-semibold tracking-tight text-ink-1"
        >
          <VewportMark className="h-8 w-8 shadow-sm transition-transform group-hover:scale-105" />
          {/* Wordmark hides on the smallest screens so the header CTA
              never overflows once the theme + locale controls are in. */}
          <span className="hidden sm:inline">{siteConfig.name}</span>
        </Link>

        <nav aria-label="Primary" className="ml-6 hidden items-center gap-6 lg:flex">
          {navLinks.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="link-underline whitespace-nowrap text-sm font-medium text-ink-2 transition-colors hover:text-ink-1"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-2.5">
          <ThemeToggle label={messages.chrome.themeToggleLabel} />
          <LocaleSwitcher locale={locale} />
          <Link
            href={siteConfig.links.login()}
            className="hidden whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium text-ink-2 transition-colors hover:text-ink-1 lg:inline-flex"
          >
            {messages.chrome.cta.signIn}
          </Link>
          <Link
            href={siteConfig.links.register()}
            /* `max-lg:min-h-11` = the 44px touch floor from
               components/v3/button-variants.ts. This CTA can't just use
               buttonVariants(): it needs the tighter px-3 so the bar still
               fits a 360px phone alongside the theme + locale controls. */
            className="group inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring max-lg:min-h-11 sm:px-3.5"
          >
            {messages.chrome.cta.getStarted}
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </Link>
          <MobileNav
            links={navLinks}
            signInLabel={messages.chrome.cta.signIn}
            signInHref={siteConfig.links.login()}
            getStartedLabel={messages.chrome.cta.getStarted}
            getStartedHref={siteConfig.links.register()}
            menuLabel={messages.chrome.menuLabel}
          />
        </div>
      </div>
    </header>
  );
}
