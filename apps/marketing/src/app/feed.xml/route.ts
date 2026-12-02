import { siteConfig } from '@/lib/site-config';
import { DEFAULT_LOCALE } from '@/lib/i18n';
import { postsNewestFirst } from '@/content/blog/registry';

/**
 * /feed.xml — an RSS 2.0 feed of the Blog / Resources articles, newest first.
 *
 * Reads the typed `content/blog/registry` so it never drifts from what the
 * /blog index renders. Items link to the English (`DEFAULT_LOCALE`) article
 * URLs — the canonical, always-present copy. Statically generated and cached at
 * the edge for an hour, alongside robots.ts / sitemap.ts / llms.txt at the app
 * root, and excluded from the locale-redirect middleware so it serves
 * un-prefixed at /feed.xml.
 */
export const dynamic = 'force-static';
export const revalidate = 3600;

/** Escape the five XML-significant characters so titles/descriptions are valid XML. */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** RFC-822 date (e.g. "Wed, 04 Jun 2026 00:00:00 GMT") from an ISO `YYYY-MM-DD`. */
function toRfc822(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toUTCString();
}

export function GET(): Response {
  const posts = postsNewestFirst();
  const base = siteConfig.url;
  const feedUrl = `${base}/feed.xml`;
  const blogUrl = `${base}/${DEFAULT_LOCALE}/blog`;
  // Newest post drives the channel's lastBuildDate; fall back to "now" if empty.
  const lastBuildDate =
    posts.length > 0 ? toRfc822(posts[0]!.datePublished) : new Date().toUTCString();

  const items = posts
    .map((post) => {
      const link = `${base}/${DEFAULT_LOCALE}/blog/${post.slug}`;
      return [
        '    <item>',
        `      <title>${escapeXml(post.title)}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
        `      <description>${escapeXml(post.description)}</description>`,
        `      <pubDate>${toRfc822(post.datePublished)}</pubDate>`,
        ...post.tags.map((tag) => `      <category>${escapeXml(tag)}</category>`),
        '    </item>',
      ].join('\n');
    })
    .join('\n');

  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    `    <title>${escapeXml(`${siteConfig.name} — Resources`)}</title>`,
    `    <link>${escapeXml(blogUrl)}</link>`,
    `    <description>${escapeXml('Vendor-neutral guides on digital-signage hardware, cost, and operations.')}</description>`,
    `    <language>${DEFAULT_LOCALE}</language>`,
    `    <lastBuildDate>${lastBuildDate}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />`,
    items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');

  return new Response(body, {
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    },
  });
}
