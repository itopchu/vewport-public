import Link from 'next/link';
import { siteConfig } from '@/lib/site-config';
import { getMessages, localizedHref, type Locale } from '@/lib/i18n';
import { CookieSettingsButton } from '@/components/consent/CookieSettingsButton';

interface FooterProps {
  locale: Locale;
}

export function Footer({ locale }: FooterProps): JSX.Element {
  const messages = getMessages(locale);
  const { groups, links } = messages.chrome.footer;

  const footerGroups: ReadonlyArray<{
    title: string;
    items: ReadonlyArray<{ label: string; href: string }>;
  }> = [
    {
      title: groups.product,
      items: [
        { label: links.features, href: localizedHref(locale, '/features') },
        { label: links.pricing, href: localizedHref(locale, '/pricing') },
        { label: links.docs, href: localizedHref(locale, '/docs') },
        { label: 'Glossary', href: localizedHref(locale, '/glossary') },
        { label: links.changelog, href: localizedHref(locale, '/changelog') },
        // Differentiator landing pages. Labels are inline English (these pages'
        // body content is English-only across locales, like the verticals /
        // comparisons); the href stays locale-prefixed via localizedHref. These
        // also give the pages inbound internal links (no orphan pages).
        { label: 'EU hosting & GDPR', href: localizedHref(locale, '/solutions/eu-hosted-gdpr-digital-signage') },
        { label: 'Offline playback', href: localizedHref(locale, '/solutions/digital-signage-offline-playback') },
        { label: 'Flat pricing', href: localizedHref(locale, '/solutions/flat-pricing-digital-signage') },
        { label: 'Bring your own AI', href: localizedHref(locale, '/solutions/ai-digital-signage-bring-your-own-ai') },
      ],
    },
    {
      title: groups.useCases,
      items: [
        { label: links.restaurants, href: localizedHref(locale, '/use-cases/restaurants') },
        { label: links.retail, href: localizedHref(locale, '/use-cases/retail') },
        { label: links.office, href: localizedHref(locale, '/use-cases/office') },
      ],
    },
    {
      title: groups.company,
      items: [
        { label: links.about, href: localizedHref(locale, '/about') },
        { label: links.customers, href: localizedHref(locale, '/customers') },
        { label: links.contact, href: localizedHref(locale, '/contact') },
      ],
    },
    {
      title: groups.legal,
      items: [
        { label: links.privacy, href: localizedHref(locale, '/privacy') },
        { label: links.cookies, href: localizedHref(locale, '/cookie-policy') },
        { label: links.terms, href: localizedHref(locale, '/terms') },
        { label: links.security, href: localizedHref(locale, '/security') },
      ],
    },
  ];

  return (
    <footer className="section-seam bg-bg-inset">
      <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 lg:px-8 lg:py-16">
        <div className="grid gap-8 md:grid-cols-[2fr_repeat(4,1fr)]">
          <div>
            <Link
              href={localizedHref(locale, '/')}
              className="flex items-center gap-2 font-display text-base font-semibold text-ink-1"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-md bg-accent font-bold text-white">
                V
              </span>
              <span>{siteConfig.name}</span>
            </Link>
            <p className="mt-3 max-w-xs text-sm leading-relaxed text-ink-3">
              {messages.chrome.footer.tagline}
            </p>
          </div>
          {/* Mobile: 2x2 grid (4 link groups across 2 columns). md+: each
              group is its own column in the parent grid via display:contents
              so the parent's md:grid-cols-[2fr_repeat(4,1fr)] still applies. */}
          <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:contents">
            {footerGroups.map((group) => (
              <div key={group.title}>
                <h3 className="font-mono text-[0.6875rem] font-medium uppercase tracking-wider text-ink-3">
                  {group.title}
                </h3>
                <ul className="mt-3 space-y-2">
                  {group.items.map((item) => (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        /* Bare 20px-tall text links were the smallest targets
                           on the site. `max-lg:min-h-11` lifts each row to the
                           44px touch floor; from `lg` up the link keeps its
                           natural height, so desktop density is untouched (and
                           the `link-underline` hairline stays tight to the
                           text, since hover only exists on the pointer side). */
                        className="link-underline inline-flex items-center text-sm text-ink-2 transition-colors hover:text-ink-1 max-lg:min-h-11"
                      >
                        {item.label}
                      </Link>
                    </li>
                  ))}
                  {group.title === groups.legal && (
                    <li>
                      <CookieSettingsButton label={links.cookieSettings} />
                    </li>
                  )}
                </ul>
              </div>
            ))}
          </div>
        </div>
        <div className="section-seam mt-12 flex flex-col items-start gap-3 pt-6 text-xs text-ink-3 sm:flex-row sm:items-center sm:justify-between">
          <span>{messages.chrome.footer.copyright(new Date().getFullYear())}</span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg-base px-2.5 py-1 font-mono text-[0.6875rem] text-ink-3">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            {messages.chrome.footer.version}
          </span>
        </div>
      </div>
    </footer>
  );
}
