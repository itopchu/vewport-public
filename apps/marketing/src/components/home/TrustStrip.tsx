import {
  Building2,
  GraduationCap,
  HeartPulse,
  Hotel,
  Store,
  UtensilsCrossed,
  type LucideIcon,
} from 'lucide-react';
import { getMessages, type Locale } from '@/lib/i18n';

/**
 * Trust strip that doesn't lie.
 *
 * Most landing pages drop a logo wall here ("trusted by Acme + Globex +
 * …"). We're in public beta — the honest move is to surface the
 * *categories* we built for, not invented customer names. When real
 * customers ship and approve being listed, this becomes a logo wall.
 *
 * Icons are positional — they line up with the catalog's `categories`
 * array (Restaurants, Retail, Offices, Schools, Healthcare, Hospitality).
 */
const ICONS: readonly LucideIcon[] = [
  UtensilsCrossed,
  Store,
  Building2,
  GraduationCap,
  HeartPulse,
  Hotel,
];

export function TrustStrip({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).home.trust;
  const categories: readonly string[] = t.categories;
  return (
    <section aria-label={t.eyebrow} className="section-seam bg-bg-base">
      <div className="mx-auto flex max-w-screen flex-col items-center gap-4 px-4 py-7 sm:px-6 lg:px-8">
        <p className="eyebrow">{t.eyebrow}</p>
        <ul className="flex flex-wrap items-center justify-center gap-2 sm:gap-2.5">
          {categories.map((label, i) => {
            const Icon = ICONS[i] ?? Building2;
            return (
              <li
                key={label}
                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg-raised/50 px-3 py-1.5 text-sm text-ink-2 backdrop-blur-sm transition-colors hover:border-line-strong hover:text-ink-1"
              >
                <Icon className="h-3.5 w-3.5 text-accent-fg" />
                <span>{label}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
