import type { MetadataRoute } from 'next';
import { siteConfig } from '@/lib/site-config';
import { localesRenderedFor } from '@/lib/seo/pageAlternates';
import { POST_SLUGS } from '@/content/blog/registry';

/**
 * /sitemap.xml
 *
 * One entry per (rendered locale × public route). Each entry surfaces
 * hreflang alternates pointing at every other locale's version of the
 * same path, so Google + Bing index the right locale for the right
 * query. "Rendered" is the operative word: a path whose body is not
 * actually translated is listed once, in the locale it really ships in
 * (see RENDERED_LOCALES in lib/seo/pageAlternates.ts).
 *
 * Add a route to PUBLIC_PATHS the same turn you add the page file
 * under app/[locale]/ — keeping the two in lockstep is the cheapest
 * way to avoid stale sitemaps. Don't enumerate routes that don't
 * exist yet (crawlers 404 → worse than absence).
 *
 * Per-route metadata: `priority` (0.0–1.0) skews crawl budget;
 * `changeFrequency` is a hint, not a contract. Keep both honest.
 */
type RouteMeta = {
  path: string;
  priority: number;
  changeFrequency: MetadataRoute.Sitemap[number]['changeFrequency'];
};

const PUBLIC_ROUTES: RouteMeta[] = [
  // Top-level conversion pages — high priority, weekly-ish updates.
  { path: '/',           priority: 1.0,  changeFrequency: 'weekly'  },
  { path: '/pricing',    priority: 0.95, changeFrequency: 'weekly'  },
  { path: '/features',   priority: 0.9,  changeFrequency: 'monthly' },
  { path: '/customers',  priority: 0.85, changeFrequency: 'monthly' },

  // Docs — the public guide hub + one entry per guide.
  { path: '/docs',                     priority: 0.8,  changeFrequency: 'monthly' },
  { path: '/docs/getting-started',     priority: 0.7,  changeFrequency: 'monthly' },
  { path: '/docs/media-library',       priority: 0.6,  changeFrequency: 'monthly' },
  { path: '/docs/designer-basics',     priority: 0.6,  changeFrequency: 'monthly' },
  { path: '/docs/compositions',        priority: 0.6,  changeFrequency: 'monthly' },
  { path: '/docs/playlists',           priority: 0.6,  changeFrequency: 'monthly' },
  { path: '/docs/screens-and-pairing', priority: 0.6,  changeFrequency: 'monthly' },
  { path: '/docs/video-walls',         priority: 0.6,  changeFrequency: 'monthly' },
  { path: '/docs/schedules',           priority: 0.6,  changeFrequency: 'monthly' },
  { path: '/docs/sound-and-audio',     priority: 0.55, changeFrequency: 'monthly' },
  { path: '/docs/admin-guide',         priority: 0.55, changeFrequency: 'monthly' },

  // Resources / blog — the index + one entry per post (enumerated from the
  // typed registry below so a new post can't drift out of the sitemap).
  { path: '/blog', priority: 0.6, changeFrequency: 'weekly' },

  // ROI / cost calculator — a high-intent pricing-adjacent tool.
  { path: '/roi-calculator', priority: 0.7, changeFrequency: 'monthly' },

  // Glossary pillar — definitional content for AI answer engines.
  { path: '/glossary', priority: 0.6, changeFrequency: 'monthly' },

  // Vertical use-case landings — same priority as features.
  { path: '/use-cases/restaurants', priority: 0.7, changeFrequency: 'monthly' },
  { path: '/use-cases/retail',      priority: 0.7, changeFrequency: 'monthly' },
  { path: '/use-cases/office',      priority: 0.7, changeFrequency: 'monthly' },
  { path: '/use-cases/gyms',        priority: 0.7, changeFrequency: 'monthly' },
  { path: '/use-cases/healthcare',  priority: 0.7, changeFrequency: 'monthly' },
  { path: '/use-cases/education',    priority: 0.7, changeFrequency: 'monthly' },
  { path: '/use-cases/hospitality',  priority: 0.7, changeFrequency: 'monthly' },

  // Competitor comparisons — high-intent BOFU.
  { path: '/compare',               priority: 0.7,  changeFrequency: 'monthly' },
  { path: '/compare/yodeck',        priority: 0.65, changeFrequency: 'monthly' },
  { path: '/compare/screencloud',   priority: 0.65, changeFrequency: 'monthly' },
  { path: '/compare/optisigns',     priority: 0.65, changeFrequency: 'monthly' },
  { path: '/compare/rise-vision',   priority: 0.65, changeFrequency: 'monthly' },
  { path: '/compare/novisign',      priority: 0.65, changeFrequency: 'monthly' },
  { path: '/compare/telemetrytv',   priority: 0.65, changeFrequency: 'monthly' },
  { path: '/compare/pickcel',       priority: 0.65, changeFrequency: 'monthly' },
  { path: '/compare/xibo',          priority: 0.65, changeFrequency: 'monthly' },
  { path: '/compare/raydiant',      priority: 0.65, changeFrequency: 'monthly' },

  // Differentiator / solution landings — high-intent, low-competition queries.
  { path: '/solutions/eu-hosted-gdpr-digital-signage',   priority: 0.7, changeFrequency: 'monthly' },
  { path: '/solutions/digital-signage-offline-playback', priority: 0.7, changeFrequency: 'monthly' },
  { path: '/solutions/flat-pricing-digital-signage',     priority: 0.7, changeFrequency: 'monthly' },
  { path: '/solutions/ai-digital-signage-bring-your-own-ai', priority: 0.7, changeFrequency: 'monthly' },

  // Company / legal — lower priority, change rarely.
  { path: '/about',     priority: 0.5,  changeFrequency: 'yearly'  },
  { path: '/contact',   priority: 0.6,  changeFrequency: 'yearly'  },
  { path: '/security',  priority: 0.55, changeFrequency: 'yearly'  },
  { path: '/changelog', priority: 0.55, changeFrequency: 'weekly'  },
  { path: '/privacy',   priority: 0.4,  changeFrequency: 'yearly'  },
  { path: '/cookie-policy', priority: 0.3, changeFrequency: 'yearly' },
  { path: '/terms',     priority: 0.4,  changeFrequency: 'yearly'  },

  // One entry per blog post, enumerated from the registry so the sitemap and
  // the content stay in lockstep (a new post is one registry row).
  ...POST_SLUGS.map(
    (slug): RouteMeta => ({
      path: `/blog/${slug}`,
      priority: 0.6,
      changeFrequency: 'monthly',
    }),
  ),
];

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();
  const entries: MetadataRoute.Sitemap = [];

  for (const route of PUBLIC_ROUTES) {
    // Only the locales this path genuinely renders in — the same source the
    // per-page <head> hreflang uses, so sitemap.xml and the pages can never
    // advertise a different set of language versions (see pageAlternates.ts).
    const rendered = localesRenderedFor(route.path);
    for (const locale of rendered) {
      const url =
        route.path === '/'
          ? `${siteConfig.url}/${locale}`
          : `${siteConfig.url}/${locale}${route.path}`;
      const languages: Record<string, string> = {};
      for (const alt of rendered) {
        languages[alt] =
          route.path === '/'
            ? `${siteConfig.url}/${alt}`
            : `${siteConfig.url}/${alt}${route.path}`;
      }
      entries.push({
        url,
        lastModified,
        priority: route.priority,
        changeFrequency: route.changeFrequency,
        alternates: { languages },
      });
    }
  }

  return entries;
}
