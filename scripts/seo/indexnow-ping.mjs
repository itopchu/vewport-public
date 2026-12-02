#!/usr/bin/env node
/**
 * IndexNow instant-index ping.
 *
 * Tells the IndexNow consortium (Bing, Yandex, Seznam, …) that a set of URLs
 * changed so they re-crawl in minutes instead of waiting for a scheduled crawl.
 * Google does NOT consume IndexNow, so this complements — does not replace —
 * the Search Console sitemap submission.
 *
 * Run after a deploy that changed public pages, e.g. as the last step of the
 * ct100 marketing deploy:
 *
 *   # ping the whole sitemap (default)
 *   INDEXNOW_KEY=... NEXT_PUBLIC_MARKETING_URL=https://vewport.com \
 *     node scripts/seo/indexnow-ping.mjs
 *
 *   # ping a specific set of changed URLs
 *   node scripts/seo/indexnow-ping.mjs https://vewport.com/en/pricing https://vewport.com/en/compare/yodeck
 *
 * No-ops cleanly (exit 0) when INDEXNOW_KEY is unset — so it is safe to wire
 * into the deploy unconditionally while the feature is dark.
 */

const ENDPOINT = 'https://api.indexnow.org/indexnow';
const SITE = (process.env.NEXT_PUBLIC_MARKETING_URL ?? 'https://vewport.com').replace(/\/+$/, '');
const KEY = process.env.INDEXNOW_KEY?.trim();
const HOST = new URL(SITE).host;
const KEY_LOCATION = `${SITE}/indexnow-key.txt`;
const MAX_URLS = 10000; // IndexNow per-request cap.

/** Pull <loc> URLs out of the rendered sitemap.xml (handles sitemap indexes). */
async function urlsFromSitemap(sitemapUrl, depth = 0) {
  if (depth > 3) return [];
  const res = await fetch(sitemapUrl, { headers: { 'User-Agent': 'vewport-indexnow/1.0' } });
  if (!res.ok) throw new Error(`Sitemap fetch failed (${res.status}) for ${sitemapUrl}`);
  const xml = await res.text();
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]);
  const isIndex = /<sitemapindex/i.test(xml);
  if (!isIndex) return locs;
  const nested = await Promise.all(locs.map((loc) => urlsFromSitemap(loc, depth + 1)));
  return nested.flat();
}

async function main() {
  if (!KEY) {
    console.log('[indexnow] INDEXNOW_KEY unset — skipping (instant indexing disabled).');
    return;
  }

  let urlList = process.argv.slice(2).filter((a) => a.startsWith('http'));
  if (urlList.length === 0) {
    console.log(`[indexnow] No URLs given — reading ${SITE}/sitemap.xml`);
    urlList = await urlsFromSitemap(`${SITE}/sitemap.xml`);
  }

  // Keep only same-host URLs (IndexNow rejects cross-host) and dedupe.
  urlList = [...new Set(urlList.filter((u) => {
    try { return new URL(u).host === HOST; } catch { return false; }
  }))].slice(0, MAX_URLS);

  if (urlList.length === 0) {
    console.log('[indexnow] Nothing to submit.');
    return;
  }

  const body = { host: HOST, key: KEY, keyLocation: KEY_LOCATION, urlList };
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });

  // IndexNow returns 200 (accepted) or 202 (accepted, validation pending).
  if (res.ok || res.status === 202) {
    console.log(`[indexnow] Submitted ${urlList.length} URL(s) — HTTP ${res.status}.`);
    return;
  }
  const text = await res.text().catch(() => '');
  throw new Error(`[indexnow] Submission failed — HTTP ${res.status} ${text}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
