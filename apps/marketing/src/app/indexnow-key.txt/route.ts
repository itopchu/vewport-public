/**
 * /indexnow-key.txt — serves the IndexNow API key so participating search
 * engines (Bing, Yandex, Seznam, and the IndexNow consortium) can verify
 * ownership when we push instant-index pings via scripts/seo/indexnow-ping.mjs.
 *
 * The key lives in the server-side `INDEXNOW_KEY` env (NOT inlined into the
 * client bundle). When unset — the dark default — we 404 rather than serve an
 * empty file, so IndexNow ownership validation cleanly fails closed instead of
 * "succeeding" against a blank key.
 *
 * Lives alongside robots.ts / sitemap.ts / llms.txt at the app root and is
 * excluded from the locale-redirect middleware so it serves un-prefixed at
 * /indexnow-key.txt (matching `keyLocation` in the ping script).
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const key = process.env.INDEXNOW_KEY?.trim();
  if (!key) {
    return new Response('Not Found', { status: 404 });
  }
  return new Response(key, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    },
  });
}
