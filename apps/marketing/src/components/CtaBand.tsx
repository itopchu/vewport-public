import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { siteConfig } from '@/lib/site-config';
import { getMessages, type Locale } from '@/lib/i18n';

export function CtaBand({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.cta;
  return (
    <section className="section-seam bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
        <div className="bg-aurora surface-card relative overflow-hidden px-6 py-14 text-center sm:px-10 sm:py-16">
          <h2 className="mx-auto max-w-2xl font-display text-3xl font-semibold tracking-tight text-ink-1 sm:text-4xl">
            {t.heading}
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-sm text-ink-2 sm:text-base">
            {t.subheading}
          </p>
          <Link
            href={siteConfig.links.register()}
            className="group mt-7 inline-flex items-center gap-1.5 rounded-md bg-accent px-6 py-3 text-base font-semibold text-white shadow-md transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            {t.button}
            <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
      </div>
    </section>
  );
}
