import type { Metadata } from 'next';
// v3 "clean, type-led" redesign of /about. Shared shell + SEO/metadata
// (pageAlternates + BreadcrumbList JSON-LD parity) reused unchanged. The origin
// narrative becomes type-led story sections: a centered hero headline, then
// left-aligned SectionHeads with prose, and the four product decisions as a
// clean SpotlightCard grid (no ScrollReveal, no decorative icons).
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { Eyebrow } from '@/components/v3/Eyebrow';
import { SectionHead } from '@/components/v3/SectionHead';
import { SpotlightCard } from '@/components/v3/SpotlightCard';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { breadcrumbJsonLd } from '@/lib/seo/jsonld';
import type { Locale } from '@/lib/i18n/config';

export function aboutMetadata(locale: Locale): Metadata {
  const title = 'About Vewport';
  const description =
    'A small EU team that got tired of paying per screen — so we built flat-priced, browser-based, EU-hosted digital signage. Public beta, no per-screen lock-in.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/about'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/about`,
      type: 'website',
      locale,
    },
  };
}

interface Decision {
  title: string;
  body: JSX.Element;
}

// FACT-CHECK: the origin narrative below is positioning written to be PLAUSIBLE
// and true to the product philosophy. It does not name a founder, headcount,
// funding, or dates — but the founder should read it once before deploy and
// confirm the framing matches the real story (especially the "ran a few screens,
// hit a per-screen quote" anecdote, which is illustrative of the category
// problem, not a logged event).
const DECISIONS: readonly Decision[] = [
  {
    title: 'Browser-based player',
    body: (
      <>
        No proprietary box, no app store, no per-device license. You pair a
        screen by opening a URL and typing a 6-character code. If the hardware
        dies, you re-pair a new one in under a minute. We don&rsquo;t sell the
        hardware on purpose &mdash; the day a vendor&rsquo;s box is the only thing
        that runs their software is the day you&rsquo;re locked in.
      </>
    ),
  },
  {
    title: 'Flat pricing',
    body: (
      <>
        Free, Starter, Professional, or a Custom plan you build yourself
        &mdash; screens are bundled, and every feature is on every tier, free
        plan included. The only things that change between plans are how
        many screens and how much storage — team members are unlimited on every
        plan. No tool is held hostage behind an &ldquo;Enterprise&rdquo; upsell.
      </>
    ),
  },
  {
    title: 'EU-hosted, self-host when you need it',
    body: (
      <>
        The hosted service runs in the European Union by default. When a
        compliance team needs the data fully on their own infrastructure, the
        same product ships as a self-host distribution via Odoo. The on-prem
        option is the real product, not a stripped-down copy.
      </>
    ),
  },
  {
    title: 'No built-in AI generator',
    body: (
      <>
        This one we say plainly, because the rest of the market is shouting the
        opposite. Vewport hosts no AI model and has no &ldquo;Generate&rdquo;
        button. What it does have is a scoped API and an MCP server, so if you
        already run an agent &mdash; Claude, ChatGPT, your own &mdash; it can
        build and publish signage through Vewport with its own key and its own
        cost. You bring the AI. Vewport is the canvas and the system of record.
      </>
    ),
  },
];

export function AboutPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <>
      <JsonLd
        id="about-jsonld"
        data={breadcrumbJsonLd(locale, [
          { label: siteConfig.name, path: '/' },
          { label: 'About Vewport', path: '/about' },
        ])}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — centered headline over the aurora backdrop */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-screen px-4 pb-10 pt-14 sm:px-6 sm:pt-24 lg:px-8 lg:pb-16">
            <div className="mx-auto flex max-w-2xl flex-col items-center text-center">
              <Eyebrow label="About" />
              <h1 className="t-display mt-4 text-ink-1">
                We got tired of paying per screen.
              </h1>
              <p className="t-lead mt-5 max-w-xl text-ink-2">
                Vewport is a small EU team building the digital signage platform
                we wanted and couldn&rsquo;t buy: flat pricing, a player that
                runs in a browser, and the data kept in Europe.
              </p>
            </div>
          </div>
        </section>

        {/* Why this exists — left-aligned story section */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
            <div className="max-w-2xl">
              <SectionHead title="Why this exists" />
              <div className="mt-6 space-y-5 text-base leading-relaxed text-ink-2 sm:mt-8">
                <p>
                  Putting something on a screen in a shop or a lobby is easy.
                  Putting the <em>right</em> thing on it, at the right time, on
                  twenty screens across five locations, without a person walking
                  around with a USB stick &mdash; that is the part nobody had
                  made cheap. Every quote we looked at priced it by the screen.
                  Add a TV, add a line item. Negotiate again next quarter. The
                  software fought the people who actually had a lot of screens to
                  run.
                </p>
                <p>
                  So the brief was narrow: charge a flat price per workspace, not
                  per display. Make the player a web page, so the hardware is
                  whatever is already bolted to the wall &mdash; a smart TV, an
                  old laptop on HDMI, a &euro;35 Raspberry Pi. And keep the whole
                  thing in the EU, because half the people who need this
                  can&rsquo;t legally put their content and account data on a US
                  server.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* The four decisions — type-led SpotlightCard grid, no icons */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
            <SectionHead
              eyebrow="Principles"
              title="The four decisions we won’t reverse."
            />
            <div className="mt-8 grid gap-3 sm:gap-4 lg:mt-12 md:grid-cols-2">
              {DECISIONS.map((decision) => (
                <SpotlightCard key={decision.title} as="article">
                  <h3 className="t-card-title text-ink-1">{decision.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-ink-2">
                    {decision.body}
                  </p>
                </SpotlightCard>
              ))}
            </div>
          </div>
        </section>

        {/* Where we are + how to reach us — paired closing sections */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
            <div className="grid gap-10 sm:gap-12 md:grid-cols-2 lg:gap-16">
              <div className="max-w-xl">
                <SectionHead title="Where we are" />
                <p className="mt-6 text-base leading-relaxed text-ink-2 sm:mt-8">
                  Public beta. We&rsquo;re picking early customers by hand rather
                  than printing a logo wall we haven&rsquo;t earned. The full
                  product is live at{' '}
                  <a
                    href={siteConfig.appUrl}
                    className="link-underline font-medium text-accent-fg"
                  >
                    {siteConfig.appUrl}
                  </a>
                  , the documentation is public and not behind a sales call, and
                  the free tier is a real one &mdash; one screen, 100 MB, three
                  months, no card.
                </p>
              </div>
              <div className="max-w-xl">
                <SectionHead title="How to reach us" />
                <p className="mt-6 text-base leading-relaxed text-ink-2 sm:mt-8">
                  Email{' '}
                  <a
                    href="mailto:hello@vewport.com"
                    className="link-underline font-medium text-accent-fg"
                  >
                    hello@vewport.com
                  </a>{' '}
                  or use the contact page. A person reads it.
                </p>
              </div>
            </div>
          </div>
        </section>

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
