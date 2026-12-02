import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import type { ResolvedPlaylist } from '@vewport/shared-types';

/**
 * NEXT-ITEM MEDIA PREFETCH (Stabilization 3.2).
 *
 * After an item COMMITS, the runner warms the NEXT item's media URLs via
 * fetch() so the responses land in the service worker's runtime caches
 * before the advance instant. Asserted here, with the global fetch mocked:
 *
 *   - exactly the next item's SW-cacheable URLs are fetched, once per
 *     commit, with `mode: 'no-cors'` and the ORIGINAL signed URL;
 *   - the currently-playing item's own URLs are never fetched (compared by
 *     X-Amz-normalized cache key, so a re-signed variant of a shared asset
 *     is excluded too);
 *   - in-flight warm-ups abort on advance and on dispose;
 *   - offline (navigator.onLine false, or the socket-offline signal) skips
 *     the batch entirely;
 *   - the one-item-ahead bound holds on 2-item and 1-item playlists (no
 *     self-prefetch, no cascade);
 *   - non-cacheable URLs (external HLS, same-origin, livestream/embed arms)
 *     are never warmed and the concurrency cap bounds parallel fetches;
 *   - epoch-grid arm times are byte-identical with prefetch ACTIVE (real
 *     fetches in flight): the boundary fires exactly on the grid;
 *   - OUR OWN HLS ladder (capability + token-twin manifest shapes) IS
 *     warmed — one chain per batch, master(cors) → lowest-bandwidth rung
 *     playlist(cors) → first {@link MAX_HLS_WARM_SEGMENTS} segments(cors) —
 *     on the shared lane pool with the shared AbortController (the
 *     backlog-trio follow-up to the Sprint 4.2 "HLS never warmed" stance).
 */

vi.mock('@vewport/renderer', () => ({
  renderCompositionToDOM: vi.fn((_composition, mount) => {
    const root = document.createElement('div');
    root.dataset['scRole'] = 'composition-root';
    mount.appendChild(root);
    return {
      apply: vi.fn(),
      replayMedia: vi.fn(),
      getPlacementCount: vi.fn(() => 0),
      dispose: vi.fn(() => {
        if (root.parentNode) root.parentNode.removeChild(root);
      }),
    };
  }),
  ensureFontsReady: vi.fn(() => Promise.resolve()),
  renderDesignToDOM: vi.fn(() => ({
    stage: document.createElement('div'),
    dispose: vi.fn(),
    update: vi.fn(),
    getElementById: vi.fn(() => null),
  })),
  renderLivestreamToDOM: vi.fn(() => ({
    el: document.createElement('div'),
    dispose: vi.fn(),
  })),
  runTransition: vi.fn(() => Promise.resolve()),
}));

// Imported after the mock is registered.
import { PlaylistRunner } from '../PlaylistRunner';
import {
  MAX_HLS_WARM_SEGMENTS,
  PREFETCH_CONCURRENCY,
} from '../MediaPrefetcher';

const A_VIDEO = 'https://cdn.example.com/media/a.mp4?X-Amz-Signature=aaa';
const B_VIDEO = 'https://cdn.example.com/media/b.mp4?X-Amz-Signature=bbb';
const B_POSTER = 'https://cdn.example.com/media/b-poster.jpg?X-Amz-Signature=bpp';
const C_IMAGE = 'https://cdn.example.com/media/c.png?X-Amz-Signature=ccc';

interface PlacementSpec {
  url: string | null;
  posterUrl?: string;
  mediaType?: string;
  kind?: 'media' | 'livestream';
  hlsManifestUrl?: string;
}

function makeItem(
  id: string,
  placements: PlacementSpec[],
  durationSeconds = 10,
): unknown {
  return {
    id,
    compositionId: 'c-' + id,
    composition: {
      id: 'c-' + id,
      name: 'comp-' + id,
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: placements.map((spec, i) => ({
        id: 'p-' + id + '-' + i,
        transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: i },
        fitMode: 'contain',
        content:
          spec.kind === 'livestream'
            ? { kind: 'livestream', url: spec.url }
            : {
                kind: 'media',
                mediaAssetId: 'asset-' + id + '-' + i,
                url: spec.url,
                mediaType: spec.mediaType ?? 'VIDEO',
                mimeType: 'video/mp4',
                ...(spec.posterUrl ? { posterUrl: spec.posterUrl } : {}),
                ...(spec.hlsManifestUrl
                  ? { hlsManifestUrl: spec.hlsManifestUrl }
                  : {}),
              },
      })),
    },
    durationSeconds,
    transition: { type: 'none', durationMs: 0 },
  };
}

function makePlaylist(items: unknown[]): ResolvedPlaylist {
  return { items } as unknown as ResolvedPlaylist;
}

/** Standard 3-item playlist: A (video), B (video + poster), C (image). */
function abcPlaylist(): ResolvedPlaylist {
  return makePlaylist([
    makeItem('A', [{ url: A_VIDEO }]),
    makeItem('B', [{ url: B_VIDEO, posterUrl: B_POSTER }]),
    makeItem('C', [{ url: C_IMAGE, mediaType: 'IMAGE' }]),
  ]);
}

interface FetchInit {
  mode: RequestMode;
  signal: AbortSignal;
}
type FetchCall = [string, FetchInit];

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

describe('PlaylistRunner next-item media prefetch', () => {
  let mount: HTMLElement;
  let runner: PlaylistRunner | null;
  let fetchMock: Mock<(...args: FetchCall) => Promise<unknown>>;

  const fetchCalls = (): FetchCall[] => fetchMock.mock.calls;
  const fetchedUrls = (): string[] => fetchCalls().map(([url]) => url);

  const setNavigatorOnLine = (value: boolean): void => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => value,
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    runner = null;
    fetchMock = vi.fn(
      (_url: string, _init: FetchInit): Promise<unknown> =>
        Promise.resolve({ ok: true }),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    runner?.dispose();
    mount.remove();
    vi.unstubAllGlobals();
    // Drop any per-test own `onLine` override so the prototype getter
    // (always true in jsdom) is restored for the next test.
    delete (window.navigator as unknown as Record<string, unknown>)['onLine'];
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('prefetches exactly the next item URLs once after a commit (no-cors, original signed URL)', async () => {
    runner = new PlaylistRunner({ mount });
    runner.apply(abcPlaylist());
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');

    // Only B (the next item) is warmed: its video AND its poster, with the
    // original signed URLs. Neither the playing item (A) nor the
    // item-after-next (C) is touched — the bound is ONE ahead.
    expect(fetchedUrls().sort()).toEqual([B_POSTER, B_VIDEO].sort());
    for (const [, init] of fetchCalls()) {
      expect(init.mode).toBe('no-cors');
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }

    // Once per commit: nothing new without another commit.
    await flush();
    await flush();
    expect(fetchCalls()).toHaveLength(2);
  });

  it('re-arms on each advance: commit of B warms only C, wrap warms A', async () => {
    runner = new PlaylistRunner({ mount });
    runner.apply(abcPlaylist());
    await flush();
    expect(fetchCalls()).toHaveLength(2); // B's video + poster

    await vi.advanceTimersByTimeAsync(10_000); // -> B commits
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
    expect(fetchedUrls()).toContain(C_IMAGE);
    expect(fetchCalls()).toHaveLength(3); // + C only, never A

    await vi.advanceTimersByTimeAsync(10_000); // -> C commits (wraps to A next)
    await flush();
    expect(runner.getCurrentItemId()).toBe('C');
    expect(fetchedUrls()).toContain(A_VIDEO);
    expect(fetchCalls()).toHaveLength(4);
  });

  it('aborts the in-flight warm-up when the runner advances', async () => {
    // Hanging fetch: the batch stays in flight until aborted.
    fetchMock.mockImplementation(() => new Promise(() => {}));
    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [{ url: B_VIDEO }]),
      ]),
    );
    await flush();
    expect(fetchCalls()).toHaveLength(1);
    const [, firstInit] = fetchCalls()[0]!;
    expect(firstInit.signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(10_000); // -> B commits
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
    // The B warm-up was aborted at the advance instant; B's commit armed a
    // fresh batch (for A) with a fresh, un-aborted signal.
    expect(firstInit.signal.aborted).toBe(true);
    expect(fetchCalls()).toHaveLength(2);
    const [, secondInit] = fetchCalls()[1]!;
    expect(secondInit.signal.aborted).toBe(false);
  });

  it('aborts the in-flight warm-up on dispose()', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    runner = new PlaylistRunner({ mount });
    runner.apply(abcPlaylist());
    await flush();
    expect(fetchCalls()).toHaveLength(2);
    const [, init] = fetchCalls()[0]!;
    expect(init.signal.aborted).toBe(false);

    runner.dispose();
    expect(init.signal.aborted).toBe(true);
  });

  it('skips prefetch entirely while navigator.onLine is false (playback unaffected, HLS chain included)', async () => {
    setNavigatorOnLine(false);
    runner = new PlaylistRunner({ mount });
    // Item B carries an own-shape HLS manifest too: the offline gate sits
    // BEFORE collection, so the warm chain is covered by the same skip.
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [
          {
            url: B_VIDEO,
            hlsManifestUrl:
              'https://api.example.com/v1/media/player-hls/asset-b/master.m3u8?org=o&exp=1&sig=s',
          },
        ]),
        makeItem('C', [{ url: C_IMAGE, mediaType: 'IMAGE' }]),
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips while the socket reports offline and resumes once back online', async () => {
    let socketOffline = true;
    runner = new PlaylistRunner({
      mount,
      isOffline: (): boolean => socketOffline,
    });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [{ url: B_VIDEO }]),
      ]),
    );
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();

    // Reconnected: the signal is read live at the NEXT commit.
    socketOffline = false;
    await vi.advanceTimersByTimeAsync(10_000); // -> B commits, warms A
    await flush();
    expect(fetchedUrls()).toEqual([A_VIDEO]);
  });

  it('holds the one-ahead bound on a 2-item playlist: one batch per commit, no cascade', async () => {
    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [{ url: B_VIDEO }]),
      ]),
    );
    await flush();
    // A on screen: exactly one warm (B). Warming B must NOT cascade into
    // warming A — only a real commit arms the next batch.
    expect(fetchedUrls()).toEqual([B_VIDEO]);
    await flush();
    expect(fetchCalls()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(10_000); // -> B commits
    await flush();
    expect(fetchedUrls()).toEqual([B_VIDEO, A_VIDEO]);
    await flush();
    expect(fetchCalls()).toHaveLength(2);
  });

  it('never prefetches on a single-item playlist (no self-prefetch)', async () => {
    runner = new PlaylistRunner({ mount });
    runner.apply(makePlaylist([makeItem('A', [{ url: A_VIDEO }])]));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    await vi.advanceTimersByTimeAsync(30_000);
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('excludes URLs shared with the playing item, compared by X-Amz-normalized key', async () => {
    const sharedA = 'https://cdn.example.com/media/shared.mp4?X-Amz-Signature=sig-a';
    const sharedB = 'https://cdn.example.com/media/shared.mp4?X-Amz-Signature=sig-b';
    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: sharedA }]),
        makeItem('B', [{ url: sharedB, posterUrl: B_POSTER }]),
      ]),
    );
    await flush();
    // The shared object is already streaming as A plays (same SW cache key
    // despite the rotated signature) — only B's unique poster is warmed.
    expect(fetchedUrls()).toEqual([B_POSTER]);
  });

  it('dedupes re-signed variants of the same object within the next item', async () => {
    const variant1 = 'https://cdn.example.com/media/dup.png?X-Amz-Signature=one';
    const variant2 = 'https://cdn.example.com/media/dup.png?X-Amz-Signature=two';
    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [
          { url: variant1, mediaType: 'IMAGE' },
          { url: variant2, mediaType: 'IMAGE' },
        ]),
      ]),
    );
    await flush();
    expect(fetchCalls()).toHaveLength(1);
    expect(fetchedUrls()).toEqual([variant1]);
  });

  it('never warms EXTERNAL HLS, same-origin, null or livestream URLs', async () => {
    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [
          { url: 'https://cdn.example.com/live/stream.m3u8' }, // external .m3u8 as media url — not a progressive route, not ours
          {
            url: null,
            // External live manifest — fails the own-shape gate (no
            // /media/player-hls/ path, no /m/ prefix): never warmed even
            // though it ends in .m3u8.
            hlsManifestUrl: 'https://live.example.com/ext/master.m3u8',
          },
          { url: window.location.origin + '/local.png', mediaType: 'IMAGE' }, // same-origin: SW routes skip it
          { url: null }, // unresolvable asset
          { url: 'https://live.example.com/feed.m3u8', kind: 'livestream' },
        ]),
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not perturb epoch-grid arm times: the boundary fires on the grid with prefetch active', async () => {
    // Pinned wall clock doubling as the sync epoch (mirrors the grid spec) —
    // unlike the grid spec's media-less items, THESE items carry media URLs,
    // so the prefetcher genuinely fires between the boundaries under test.
    const T0 = 1_700_000_000_000;
    vi.setSystemTime(T0);
    runner = new PlaylistRunner({ mount });
    runner.setSyncEpoch(T0);
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [{ url: B_VIDEO }]),
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // Prefetch ran on the grid-scheduled path too.
    expect(fetchedUrls()).toEqual([B_VIDEO]);

    // The grid arm is the FULL remainder of A's 10s slot: one ms before the
    // boundary nothing has advanced (a shortened/perturbed arm would have
    // fired by now)…
    await vi.advanceTimersByTimeAsync(9_999);
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    expect(fetchCalls()).toHaveLength(1);

    // …and the boundary itself cuts to B exactly on the grid; B's commit
    // then warms A (the wrap target).
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
    expect(fetchedUrls()).toEqual([B_VIDEO, A_VIDEO]);

    // Second boundary holds the same cadence: B owns its full slot too.
    await vi.advanceTimersByTimeAsync(9_999);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
  });

  it('re-arms the warm-up for the NEW next item when a playlist edit keeps the playing item', async () => {
    const D_VIDEO = 'https://cdn.example.com/media/d.mp4?X-Amz-Signature=ddd';
    // Hanging fetches: the B warm-up stays in flight so the reconcile's
    // internal abort is observable on its signal.
    fetchMock.mockImplementation(() => new Promise(() => {}));
    runner = new PlaylistRunner({ mount });
    runner.apply(abcPlaylist());
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // A committed: B's warm-up batch is in flight.
    expect(fetchedUrls().sort()).toEqual([B_POSTER, B_VIDEO].sort());
    const [, staleInit] = fetchCalls()[0]!;
    expect(staleInit.signal.aborted).toBe(false);

    // Playlist edit: A stays on screen (reconcile branch — no re-mount), but
    // the item AFTER A is now D. The stale warm-up is aborted and D is warmed
    // so the in-flight advance timer cuts to a cache hit.
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('D', [{ url: D_VIDEO }]),
      ]),
    );
    await flush();
    expect(runner.getCurrentItemId()).toBe('A'); // no visible restart
    expect(staleInit.signal.aborted).toBe(true);
    expect(fetchedUrls()).toContain(D_VIDEO);
    const [, freshInit] = fetchCalls()[fetchCalls().length - 1]!;
    expect(freshInit.signal.aborted).toBe(false);
  });

  it('caps parallel warm-up fetches at the configured concurrency', async () => {
    const resolvers: Array<() => void> = [];
    fetchMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(() => resolve());
        }),
    );
    const urls = [
      'https://cdn.example.com/media/one.mp4?X-Amz-Signature=1',
      'https://cdn.example.com/media/two.jpg?X-Amz-Signature=2',
      'https://cdn.example.com/media/three.png?X-Amz-Signature=3',
    ];
    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [
          { url: urls[0]! },
          { url: urls[1]!, mediaType: 'IMAGE' },
          { url: urls[2]!, mediaType: 'IMAGE' },
        ]),
      ]),
    );
    await flush();
    // Only the first PREFETCH_CONCURRENCY lanes start; the third URL waits.
    expect(fetchCalls()).toHaveLength(PREFETCH_CONCURRENCY);

    resolvers[0]!();
    await flush();
    expect(fetchCalls()).toHaveLength(3);
    expect(fetchedUrls().sort()).toEqual([...urls].sort());
  });
});

// ---- OWN-HLS warm chain (backlog-trio item C) ------------------------------

const CAP_MASTER =
  'https://api.example.com/v1/media/player-hls/asset-9/master.m3u8' +
  '?org=org-1&exp=1700000000&sig=AAA';
const CAP_RUNG_LOW =
  'https://api.example.com/v1/media/player-hls/asset-9/playlist' +
  '?org=org-1&key=transcoded%2Fasset-9%2F360p%2Fplaylist.m3u8&exp=1700000000&sig=r360';
const CAP_SEG = (n: number): string =>
  'https://s3.example.com/transcoded/asset-9/360p/seg-00' +
  String(n) +
  '.ts?X-Amz-Signature=s' +
  String(n);

/** Capability master: RELATIVE 'playlist?…' rung URIs (as the API emits). */
const CAP_MASTER_BODY = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
  'playlist?org=org-1&key=transcoded%2Fasset-9%2F1080p%2Fplaylist.m3u8&exp=1700000000&sig=r1080',
  '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
  'playlist?org=org-1&key=transcoded%2Fasset-9%2F360p%2Fplaylist.m3u8&exp=1700000000&sig=r360',
].join('\n');

/** Presign-mode rung playlist: absolute presigned segment URLs. */
const CAP_RUNG_BODY = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:6',
  '#EXTINF:6.0,',
  CAP_SEG(0),
  '#EXTINF:6.0,',
  CAP_SEG(1),
  '#EXTINF:6.0,',
  CAP_SEG(2),
  '#EXT-X-ENDLIST',
].join('\n');

const TOKEN_BASE = 'https://cdn.example.com/m/AbCdEfGhIjKlMnOpQrStUv';
const TOKEN_MASTER = TOKEN_BASE + '/transcoded/asset-9/master-token.m3u8';
const TOKEN_RUNG = TOKEN_BASE + '/transcoded/asset-9/360p/playlist-token.m3u8';
const TOKEN_SEG = (n: number): string =>
  TOKEN_BASE + '/transcoded/asset-9/360p/seg-00' + String(n) + '.ts';

/** Token twin master: ABSOLUTE /m/ rung URLs (as the token twins author). */
const TOKEN_MASTER_BODY = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
  TOKEN_BASE + '/transcoded/asset-9/1080p/playlist-token.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
  TOKEN_RUNG,
].join('\n');

const TOKEN_RUNG_BODY = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:6',
  '#EXTINF:6.0,',
  TOKEN_SEG(0),
  '#EXTINF:6.0,',
  TOKEN_SEG(1),
  '#EXTINF:6.0,',
  TOKEN_SEG(2),
  '#EXT-X-ENDLIST',
].join('\n');

describe('PlaylistRunner next-item HLS warm chain (own ladder only)', () => {
  let mount: HTMLElement;
  let runner: PlaylistRunner | null;
  let fetchMock: Mock<(...args: FetchCall) => Promise<unknown>>;
  /** Exact-URL → manifest body served by the fetch mock (with `text()`). */
  const hlsBodies = new Map<string, string>();

  const fetchCalls = (): FetchCall[] => fetchMock.mock.calls;
  const fetchedUrls = (): string[] => fetchCalls().map(([url]) => url);

  /** Serve manifest bodies for known URLs; plain ok-response otherwise. */
  const serveHlsBodies = (): void => {
    fetchMock.mockImplementation((url: string): Promise<unknown> => {
      const body = hlsBodies.get(url);
      if (body !== undefined) {
        return Promise.resolve({
          ok: true,
          text: (): Promise<string> => Promise.resolve(body),
        });
      }
      return Promise.resolve({ ok: true });
    });
  };

  /** The chain settles over several sequential awaits — flush deeper. */
  const flushDeep = async (): Promise<void> => {
    for (let i = 0; i < 32; i += 1) await Promise.resolve();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    runner = null;
    hlsBodies.clear();
    fetchMock = vi.fn(
      (_url: string, _init: FetchInit): Promise<unknown> =>
        Promise.resolve({ ok: true }),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    runner?.dispose();
    mount.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('warms a capability ladder: master (cors) → lowest-bandwidth rung (cors) → exactly 2 segments (cors)', async () => {
    hlsBodies.set(CAP_MASTER, CAP_MASTER_BODY);
    hlsBodies.set(CAP_RUNG_LOW, CAP_RUNG_BODY);
    serveHlsBodies();

    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [{ url: B_VIDEO, hlsManifestUrl: CAP_MASTER }]),
      ]),
    );
    await flushDeep();
    expect(runner.getCurrentItemId()).toBe('A');

    const urls = fetchedUrls();
    // Progressive URL + the full chain: master, the LOWEST-bandwidth rung
    // (relative 'playlist?…' URI resolved against the master URL), then
    // exactly MAX_HLS_WARM_SEGMENTS segments — never the 1080p rung, never
    // the third segment.
    expect(urls).toContain(B_VIDEO);
    expect(urls).toContain(CAP_MASTER);
    expect(urls).toContain(CAP_RUNG_LOW);
    expect(urls).toContain(CAP_SEG(0));
    expect(urls).toContain(CAP_SEG(1));
    expect(urls).not.toContain(CAP_SEG(2));
    expect(urls.filter((u) => u.includes('1080p'))).toHaveLength(0);
    expect(fetchCalls()).toHaveLength(3 + MAX_HLS_WARM_SEGMENTS);

    // Modes: progressive stays no-cors; EVERY HLS hop is cors (readable
    // bodies + hls.js's own request mode — an opaque entry could not serve
    // its CORS playback requests).
    for (const [u, init] of fetchCalls()) {
      expect(init.mode, u).toBe(u === B_VIDEO ? 'no-cors' : 'cors');
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('warms a token-twin ladder (absolute /m/ URIs) the same way', async () => {
    hlsBodies.set(TOKEN_MASTER, TOKEN_MASTER_BODY);
    hlsBodies.set(TOKEN_RUNG, TOKEN_RUNG_BODY);
    serveHlsBodies();

    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [{ url: null, hlsManifestUrl: TOKEN_MASTER }]),
      ]),
    );
    await flushDeep();

    expect(fetchedUrls()).toEqual([
      TOKEN_MASTER,
      TOKEN_RUNG,
      TOKEN_SEG(0),
      TOKEN_SEG(1),
    ]);
    for (const [, init] of fetchCalls()) {
      expect(init.mode).toBe('cors');
    }
  });

  it('aborts the warm chain mid-flight on dispose (no segments after the abort)', async () => {
    fetchMock.mockImplementation((url: string): Promise<unknown> => {
      if (url === CAP_MASTER) {
        return Promise.resolve({
          ok: true,
          text: (): Promise<string> => Promise.resolve(CAP_MASTER_BODY),
        });
      }
      return new Promise(() => {}); // the rung fetch hangs
    });

    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [{ url: null, hlsManifestUrl: CAP_MASTER }]),
      ]),
    );
    await flushDeep();

    expect(fetchedUrls()).toEqual([CAP_MASTER, CAP_RUNG_LOW]);
    const [, rungInit] = fetchCalls()[1]!;
    expect(rungInit.signal.aborted).toBe(false);

    runner.dispose();
    expect(rungInit.signal.aborted).toBe(true);
    await flushDeep();
    expect(fetchCalls()).toHaveLength(2); // the chain never reached a segment
  });

  it('excludes a manifest shared with the playing item across capability rotation (org/exp/sig-normalized key)', async () => {
    serveHlsBodies();
    const rotated =
      'https://api.example.com/v1/media/player-hls/asset-9/master.m3u8' +
      '?org=org-1&exp=1700009999&sig=ZZZ';
    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO, hlsManifestUrl: CAP_MASTER }]),
        makeItem('B', [{ url: B_VIDEO, hlsManifestUrl: rotated }]),
      ]),
    );
    await flushDeep();

    // Same asset, rotated capability params: the manifest is ALREADY
    // streaming as A plays — only B's unique progressive URL is warmed.
    expect(fetchedUrls()).toEqual([B_VIDEO]);
  });

  it('warms at most ONE manifest chain per batch', async () => {
    // No text() on the default response → each chain would stop after its
    // master fetch; only the FIRST manifest may be fetched at all.
    const otherMaster =
      'https://api.example.com/v1/media/player-hls/asset-8/master.m3u8' +
      '?org=org-1&exp=1700000000&sig=BBB';
    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [
          { url: null, hlsManifestUrl: CAP_MASTER },
          { url: null, hlsManifestUrl: otherMaster },
        ]),
      ]),
    );
    await flushDeep();

    expect(fetchedUrls()).toEqual([CAP_MASTER]);
  });

  it('the concurrency cap bounds HLS warm fetches too (shared lane pool)', async () => {
    const resolvers: Array<() => void> = [];
    fetchMock.mockImplementation(
      () =>
        new Promise<unknown>((resolve) => {
          resolvers.push(() => resolve({ ok: true }));
        }),
    );
    const IMG_1 = 'https://cdn.example.com/media/one.jpg?X-Amz-Signature=1';
    const IMG_2 = 'https://cdn.example.com/media/two.png?X-Amz-Signature=2';
    runner = new PlaylistRunner({ mount });
    runner.apply(
      makePlaylist([
        makeItem('A', [{ url: A_VIDEO }]),
        makeItem('B', [
          { url: IMG_1, mediaType: 'IMAGE' },
          { url: IMG_2, mediaType: 'IMAGE' },
          { url: null, hlsManifestUrl: CAP_MASTER },
        ]),
      ]),
    );
    await flushDeep();
    // Both lanes are busy on the progressive URLs; the chain WAITS — it is
    // a pool task, not a bandwidth exemption.
    expect(fetchCalls()).toHaveLength(PREFETCH_CONCURRENCY);
    expect(fetchedUrls()).toEqual([IMG_1, IMG_2]);

    resolvers[0]!();
    await flushDeep();
    expect(fetchCalls()).toHaveLength(3);
    expect(fetchedUrls()[2]).toBe(CAP_MASTER);
  });
});
