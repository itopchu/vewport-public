import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      strategies: 'generateSW',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'Vewport Player',
        short_name: 'Vewport Player',
        description: 'Digital signage player for Vewport',
        theme_color: '#000000',
        background_color: '#000000',
        display: 'fullscreen',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/v1\//, /\/api\//],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/v1/player'),
            // URL-scoped local config owns offline fallback. An HTTP cache
            // entry can predate a realtime update and must never replace it.
            handler: 'NetworkOnly',
          },
          {
            // Match by PATHNAME extension, not the whole URL: signage media is
            // served as presigned CDN URLs ending in "?X-Amz-Signature=…", so a
            // "$"-anchored regex never matched them and the cache stayed dead.
            urlPattern: ({ url, sameOrigin }) =>
              !sameOrigin && /\.(?:png|jpg|jpeg|svg|webp|gif|avif)$/i.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'vewport-player-images',
              expiration: { maxEntries: 256, maxAgeSeconds: 60 * 60 * 24 * 7 },
              cacheableResponse: { statuses: [0, 200] },
              // Re-signing rotates the X-Amz-* params every config fetch. Drop
              // them from the cache key so every signed variant of the SAME
              // object collapses to one entry — first load hits the network,
              // every loop/reconnect/re-sign afterwards is served from disk.
              plugins: [
                {
                  cacheKeyWillBeUsed: async ({ request }) => {
                    const u = new URL(request.url);
                    for (const key of [...u.searchParams.keys()]) {
                      if (key.toLowerCase().startsWith('x-amz-')) u.searchParams.delete(key);
                    }
                    return u.href;
                  },
                },
              ],
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) =>
              !sameOrigin && /\.(?:mp4|webm)$/i.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'vewport-player-media',
              expiration: { maxEntries: 24, maxAgeSeconds: 60 * 60 * 24 * 7 },
              rangeRequests: true,
              cacheableResponse: { statuses: [0, 200] },
              plugins: [
                {
                  cacheKeyWillBeUsed: async ({ request }) => {
                    const u = new URL(request.url);
                    for (const key of [...u.searchParams.keys()]) {
                      if (key.toLowerCase().startsWith('x-amz-')) u.searchParams.delete(key);
                    }
                    return u.href;
                  },
                },
              ],
            },
          },
          // ── HLS offline resilience (Sprint 4.2) ─────────────────────────
          // Until now only progressive media survived an outage: HLS
          // manifests + segments were never cached, so a network/API drop
          // killed hls.js after its retry budget and the screen only
          // survived via the raw-mp4 fatal fallback. The two routes below
          // make the HLS tree itself replayable from disk.
          //
          // NOTE ON SERIALIZATION: generateSW stringifies every urlPattern /
          // plugin function into the emitted sw.js — module-scope helpers
          // from this file do NOT exist at SW runtime, so each function
          // below is deliberately self-contained (the routes above already
          // follow the same rule).
          //
          // ROUTE ORDERING: workbox matches routes in registration order,
          // first match wins — but these matchers are disjoint by design:
          // a .ts/.m4s segment can't hit the image (png|jpg|…) or mp4|webm
          // extension matchers, an .m3u8 / player-hls path can't either,
          // and none of them start with the API route's '/v1/player'
          // pathname prefix ('/v1/media/player-hls/…' diverges at '/v1/m').
          {
            // HLS media segments. Matched by pathname extension exactly like
            // the mp4/webm route (presign queries live AFTER the extension),
            // but additionally constrained to OUR delivery shapes — token
            // gateway ('/m/<token>/…', stable URLs) or presigned bucket URLs
            // (rotating 'X-Amz-*' query). The constraint exists because the
            // player also plays EXTERNAL live HLS (livestream content):
            // live segments are write-once garbage (~600/hour at 6 s
            // cadence) that would flush every VOD segment out of a bare
            // extension-matched cache and burn disk for entries that are
            // never re-fetched. External URLs simply pass through uncached,
            // which is exactly today's behavior for live content.
            // '.m4s' rides along so a future fMP4 ladder lands here too.
            urlPattern: ({ url, sameOrigin }) => {
              if (sameOrigin || !/\.(?:ts|m4s)$/i.test(url.pathname)) return false;
              if (url.pathname.startsWith('/m/')) return true; // token mode
              for (const key of [...url.searchParams.keys()]) {
                if (key.toLowerCase().startsWith('x-amz-')) return true; // presign mode
              }
              return false;
            },
            handler: 'CacheFirst',
            options: {
              cacheName: 'vewport-player-hls-segments',
              // Budget: the transcoder cuts 6 s segments (media.processor.ts
              // '-hls_time 6') across a ≤5-rung ladder (2160/1080/720/480/
              // 360p), so a typical 60 s signage clip is 10 segments per
              // rung — 50 files if every rung were fetched, though a steady-
              // state player touches 1–2 rungs (ABR start + settled rung).
              // 1024 ≈ 2× the original 512 sizing after the fleet-stability
              // review: at 6 s cadence 512 holds only ~51 rung-minutes, so a
              // SINGLE >51-min looping video (menu boards, lobby loops) would
              // LRU-flush every other asset's segments and then its own head,
              // silently zeroing offline resilience device-wide. 1024 doubles
              // the horizon (~102 rung-minutes; ~4 GB worst case at the
              // 1080p/5 Mbps rung — same order as the 24-entry mp4 cache).
              // KNOWN LIMIT, deliberate: content longer than ~100 min per
              // rung still churns this cache; such screens keep the raw-mp4
              // SW fallback for offline. The original sizing rationale:
              // 512 ≈ the mp4 route's 24-asset philosophy × ~20 segments
              // (a two-minute clip on its settled rung). Disk cap: a 6 s
              // segment at the 1080p/5 Mbps rung is ~3.75 MB, so the worst
              // case is ~2 GB — the same order as the 24-entry mp4 cache —
              // bounded by LRU eviction plus the 7-day maxAge shared with
              // every other media route. Own cache name so segment-count
              // eviction pressure never evicts whole progressive videos
              // (and vice versa).
              expiration: { maxEntries: 1024, maxAgeSeconds: 60 * 60 * 24 * 7 },
              // Safari's native HLS loader can issue ranged segment
              // requests; as on the mp4 route, serve those by slicing the
              // complete cached response (the plugin never WRITES partial
              // responses — a 206 is rejected by cacheableResponse anyway).
              rangeRequests: true,
              cacheableResponse: { statuses: [0, 200] },
              plugins: [
                {
                  // Presign mode re-signs segment URLs on every variant-
                  // playlist rewrite; strip the rotating X-Amz-* params so
                  // every signed variant of the SAME segment collapses to
                  // one entry (token-mode '/m/' URLs carry no such params
                  // and pass through unchanged). Identical normalization to
                  // the image/media routes above.
                  cacheKeyWillBeUsed: async ({ request }) => {
                    const u = new URL(request.url);
                    for (const key of [...u.searchParams.keys()]) {
                      if (key.toLowerCase().startsWith('x-amz-')) u.searchParams.delete(key);
                    }
                    return u.href;
                  },
                },
              ],
            },
          },
          {
            // HLS manifests — the three shapes the player actually fetches:
            //  1. capability master:   …/v1/media/player-hls/:id/master.m3u8
            //                          ?org=…&exp=…&sig=…
            //  2. capability variant:  …/v1/media/player-hls/:id/playlist
            //                          ?org=…&key=…&exp=…&sig=…  — NO file
            //     extension! Matched via the player-hls path marker; without
            //     it the rung playlist would never cache and offline replay
            //     would die at the ladder's second hop in presign mode.
            //  3. token twins:         /m/<token>/…/master-token.m3u8 and
            //                          …/playlist-token.m3u8 — stable URLs,
            //     caught by the extension + '/m/' shape match (deliberately
            //     NOT a hostname match: CDN hosts differ per deploy).
            // External live-stream playlists (livestream content) are
            // excluded for the same reason as their segments above — a live
            // playlist mutates every few seconds and replaying a stale copy
            // offline buys a stall, not resilience.
            urlPattern: ({ url, sameOrigin }) => {
              if (sameOrigin) return false;
              if (url.pathname.includes('/media/player-hls/')) {
                return /\.m3u8$/i.test(url.pathname) || url.pathname.endsWith('/playlist');
              }
              if (!/\.m3u8$/i.test(url.pathname)) return false;
              if (url.pathname.startsWith('/m/')) return true; // token twins
              for (const key of [...url.searchParams.keys()]) {
                if (key.toLowerCase().startsWith('x-amz-')) return true; // presigned playlist
              }
              return false;
            },
            // NetworkFirst, not CacheFirst: the manifest is the ONE mutable
            // hop of the HLS tree (a re-transcode / twin re-author changes
            // its bytes and its segment references), so a live network copy
            // must always win; the cache is strictly an outage fallback.
            handler: 'NetworkFirst',
            options: {
              cacheName: 'vewport-player-hls-manifests',
              // 8 s (raised from 3 s after review): a slow-but-ALIVE origin
              // (congestion, brownout) answering in 4–8 s must win over the
              // cached copy — in presign mode a stale cached manifest carries
              // possibly-expired segment presigns, so serving it while the
              // origin was actually reachable trades a slow-but-working play
              // for 403-burn toward a fatal. 8 s still sits inside hls.js's
              // own 10 s manifest-load timeout, so the true-outage path
              // (fetch rejects / >8 s) degrades to a disk hit before hls.js
              // gives up. KNOWN LIMIT, deliberate: NetworkFirst treats ANY
              // HTTP response as success, so an origin that is up but
              // erroring (401/403/5xx) returns that error to hls.js verbatim
              // rather than the cached ladder — those screens survive via
              // the raw-src mp4 fallback; expressing status-based cache
              // fallback needs injectManifest, out of scope for generateSW.
              networkTimeoutSeconds: 8,
              // 144 = the media route's 24-asset philosophy × (1 master +
              // ≤5 rung playlists per asset). Manifests are ~KB each, so
              // the byte cost is noise. 7 days matches the segment cache:
              // the cached copy is only SERVED when the network is down,
              // and its segment URIs resolve against the X-Amz-normalized
              // segment cache regardless of the embedded presign expiry —
              // a week-old manifest replays exactly as well as week-old
              // segments.
              expiration: { maxEntries: 144, maxAgeSeconds: 60 * 60 * 24 * 7 },
              // The API serves capability playlists with Cache-Control:
              // no-store (short-lived signatures inside). Workbox runtime
              // caching ignores origin freshness headers by design, and
              // caching here is deliberate — replaying the last-known-good
              // ladder while the API is dark is the entire point; the
              // no-store contract still governs HTTP/edge caches.
              cacheableResponse: { statuses: [0, 200] },
              plugins: [
                {
                  cacheKeyWillBeUsed: async ({ request }) => {
                    const u = new URL(request.url);
                    // Presign normalization — same as every media route.
                    for (const key of [...u.searchParams.keys()]) {
                      if (key.toLowerCase().startsWith('x-amz-')) u.searchParams.delete(key);
                    }
                    // Capability normalization: org/exp/sig re-mint every
                    // TTL/2 by design (PlayerHlsUrlSigner's quantized
                    // expiry), so leaving them in the key makes every
                    // rotation a cache MISS and offline replay breaks as
                    // soon as the last-cached signature rotates out.
                    // Stripped ONLY on player-hls paths (org/exp/sig can be
                    // meaningful params elsewhere) and ONLY those three —
                    // 'key' survives because it names WHICH rung playlist
                    // this is. Mirrors the player's contentSignature
                    // normalization (src/engine/content-signature.ts).
                    if (u.pathname.includes('/media/player-hls/')) {
                      u.searchParams.delete('org');
                      u.searchParams.delete('exp');
                      u.searchParams.delete('sig');
                    }
                    return u.href;
                  },
                },
              ],
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@vewport/shared-types': path.resolve(__dirname, '../../packages/shared-types/src'),
    },
  },
  server: {
    port: 4402,
    strictPort: true,
    host: true,
    // The dev recorder service (compose --profile recorder) loads the player
    // at its container hostname; Vite's default host allow-list rejects it
    // with a "Blocked request" page — which the recorder then captures
    // instead of the screen. Dev-only (prod player is nginx-served).
    allowedHosts: ['player'],
  },
  preview: {
    port: 4402,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    // Source maps in dev/preview only. The prod player is served to every
    // kiosk screen; shipping ~MBs of .map files (and exposing source) buys
    // nothing on an unattended display. `vite build` runs in production mode.
    sourcemap: mode !== 'production',
    target: 'es2022',
  },
}));
