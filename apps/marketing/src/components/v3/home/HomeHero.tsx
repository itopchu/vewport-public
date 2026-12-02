import Link from 'next/link';
import { getMessages } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';
import { siteConfig } from '@/lib/site-config';
import { ProductFrame } from '@/components/v3/ProductFrame';
import { buttonVariants } from '@/components/v3/button-variants';

/**
 * Home hero (v3) — a clean, type-led, asymmetric above-the-fold split.
 *
 * Left (7/12): a single compact status line (one cyan dot — the only mark,
 * and it encodes "public beta" status), the locale-aware display headline,
 * a constrained lead, the two CTAs (a filled accent button + a quiet ghost
 * link), and a plain hairline-separated micro-trust row. No icons on the
 * CTAs, no check marks on the trust row — the copy and hierarchy carry it.
 *
 * Right (5/12): the real dashboard inside <ProductFrame/> (the LCP artifact,
 * the one above-the-fold entrance). Backdrop is `bg-aurora` — one of only
 * two places it is allowed. Left-aligned, never centered.
 */
export function HomeHero({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.hero;
  return (
    <section className="bg-aurora">
      <div className="mx-auto max-w-screen px-4 pb-10 pt-14 sm:px-6 sm:pb-16 sm:pt-20 lg:px-8 lg:pb-20 lg:pt-28">
        <div className="grid items-center gap-8 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-7">
            <p className="inline-flex items-center gap-2 text-sm font-medium text-ink-2">
              <span
                aria-hidden
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-bright"
              />
              {t.badge}
            </p>

            <h1 className="t-display mt-5 max-w-[20ch] text-ink-1">{t.title}</h1>

            <p className="t-lead mt-6 max-w-[38rem] text-ink-2">{t.subtitle}</p>

            <div className="mt-8 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
              <Link
                href={siteConfig.links.register()}
                className={buttonVariants({ variant: 'primary', size: 'lg' })}
              >
                {t.ctaPrimary}
              </Link>
              <a
                href="#model"
                className={buttonVariants({
                  variant: 'ghost',
                  size: 'lg',
                  className: 'link-underline px-2 font-medium text-ink-1',
                })}
              >
                {t.ctaSecondary}
              </a>
            </div>

            <p className="mt-5 text-sm text-ink-3">{t.disclaimer}</p>

            <ul className="mt-7 grid grid-cols-2 gap-2 text-sm text-ink-3 sm:flex sm:flex-wrap sm:items-center sm:gap-x-3 sm:gap-y-2">
              {t.heroTrust.map((point, i) => (
                <li key={point} className="inline-flex min-w-0 items-center gap-x-3">
                  {i > 0 && (
                    <span aria-hidden className="hidden h-3 w-px bg-line-strong sm:block" />
                  )}
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-5">
            <ProductFrame />
          </div>
        </div>
      </div>
    </section>
  );
}
