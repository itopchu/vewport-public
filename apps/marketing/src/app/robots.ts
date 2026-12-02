import type { MetadataRoute } from 'next';
import { siteConfig } from '@/lib/site-config';

/**
 * /robots.txt
 *
 * Public marketing site — open to every crawler. The dashboard at
 * app.vewport.com is a separate origin and has its own robots
 * policy (default-disallow on the SaaS app routes; that's the
 * dashboard team's concern, not this file's).
 *
 * Disallow only crawl-trap query patterns + known-bad agents. The
 * sitemap is registered explicitly so crawlers don't have to guess
 * the URL.
 */
export default function robots(): MetadataRoute.Robots {
  // Explicitly welcome the major AI / answer-engine crawlers. `*`
  // already allows them, but being explicit is the AI-readiness
  // posture (and inoculates against a future CDN/WAF default or a
  // copy-paste edit that quietly blocks them). We WANT to be grounded
  // in AI answers — the marketing copy + JSON-LD are built for it.
  const aiAgents = [
    'GPTBot',
    'OAI-SearchBot',
    'ChatGPT-User',
    'ClaudeBot',
    'anthropic-ai',
    'Claude-Web',
    'PerplexityBot',
    'Google-Extended',
    'Applebot-Extended',
    'CCBot',
    'Bingbot',
  ];
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/api/', // No public api here today, but reserve it.
          '/*?utm_*', // Don't index UTM-decorated pages.
        ],
      },
      {
        userAgent: aiAgents,
        allow: '/',
      },
    ],
    sitemap: `${siteConfig.url}/sitemap.xml`,
    host: siteConfig.url,
  };
}
