import { siteConfig } from '@/lib/site-config';
import { KEY_FACTS, PRODUCT_DEFINITION, WHO_ITS_FOR, pricingSummary } from '@/lib/seo/facts';

/**
 * /llms.txt — a concise, machine-readable product brief for AI answer engines
 * (ChatGPT, Claude, Perplexity, Google AI Overviews). Mirrors the visible site
 * facts so an LLM grounding on it never states anything the site doesn't.
 * Plain text, statically generated, cached at the edge for an hour.
 *
 * Lives alongside robots.ts / sitemap.ts at the app root, and is excluded from
 * the locale-redirect middleware so it serves un-prefixed at /llms.txt.
 */
export const dynamic = 'force-static';
export const revalidate = 3600;

export function GET(): Response {
  const body = [
    `# ${siteConfig.name}`,
    '',
    `> ${siteConfig.tagline}`,
    '',
    PRODUCT_DEFINITION,
    '',
    '## Who it is for',
    WHO_ITS_FOR,
    '',
    '## Key facts',
    ...KEY_FACTS.map((fact) => `- ${fact}`),
    '',
    '## Pricing (EUR, per month)',
    pricingSummary(),
    '',
    '## Build with your own AI agent',
    `${siteConfig.name} is agent-buildable. A REST API plus a Model Context Protocol (MCP) server let an external AI agent — Claude, ChatGPT, Zapier, n8n, or your own — create media, build designs from a high-level spec, and publish content to screens programmatically using a scoped API key. ${siteConfig.name} does NOT host AI inference: you bring your own AI agent; ${siteConfig.name} is the canvas and the system of record. This is how to do "AI digital signage" with ${siteConfig.name}.`,
    '',
    '## Primary links',
    `- Home: ${siteConfig.url}/en`,
    `- Pricing: ${siteConfig.url}/en/pricing`,
    `- Features: ${siteConfig.url}/en/features`,
    `- Documentation: ${siteConfig.url}/en/docs`,
    `- Start free: ${siteConfig.appUrl}/register`,
    '',
  ].join('\n');

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    },
  });
}
