import {
  hasTokenHlsManifests,
  tokenizeMasterManifest,
  tokenizeVariantPlaylist,
} from '../hls-token-manifests';
import { hlsTokenManifestKey } from '../media-keys';
import type { MediaRendition } from '@vewport/shared-types';

/**
 * Stabilization 3.3 — token-manifest authoring transforms.
 *
 * These pin the byte-level contract of the pre-authored token twins: every
 * child URI (variant playlist / segment / EXT-X-MAP / EXT-X-KEY) becomes an
 * ABSOLUTE stable token URL, everything else is preserved verbatim, and the
 * output is deterministic (same input ⇒ identical bytes) — the property that
 * makes the twins safe to write once and edge-cache immutably.
 */

/** Deterministic fake of MediaTokenService.tokenUrl — the real crypto is pinned by media-token.service.spec. */
function tokenUrlFor(key: string): string {
  return 'https://cdn.test/m/TOK_' + key.replace(/[^A-Za-z0-9]/g, '_') + '/' + key;
}

const MASTER_KEY = 'transcoded/content/blob-1/master.m3u8';

const MASTER_RAW = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
  '1080p/playlist.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360,CODECS="avc1.42e01e,mp4a.40.2"',
  '360p/playlist.m3u8',
  '',
].join('\n');

const VARIANT_KEY = 'transcoded/content/blob-1/1080p/playlist.m3u8';

const VARIANT_RAW = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:6',
  '#EXT-X-PLAYLIST-TYPE:VOD',
  '#EXTINF:6.000000,',
  'segment-00000.ts',
  '#EXTINF:6.000000,',
  'segment-00001.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

describe('hlsTokenManifestKey — deterministic twin-key derivation', () => {
  it('derives master-token.m3u8 / playlist-token.m3u8 from the raw keys', () => {
    expect(hlsTokenManifestKey('transcoded/content/b/master.m3u8')).toBe(
      'transcoded/content/b/master-token.m3u8',
    );
    expect(hlsTokenManifestKey('transcoded/content/b/1080p/playlist.m3u8')).toBe(
      'transcoded/content/b/1080p/playlist-token.m3u8',
    );
    // Legacy (entry-keyed) layout derives the same way — no migration needed.
    expect(hlsTokenManifestKey('transcoded/asset-1/master.m3u8')).toBe(
      'transcoded/asset-1/master-token.m3u8',
    );
  });

  it('never collides with pipeline-authored names (only the worker writes under transcoded/)', () => {
    // The processor's only basenames are master.m3u8 / playlist.m3u8 /
    // segment-*.ts; user uploads live under raw/<org>/<mediaId>/… entirely.
    const derived = hlsTokenManifestKey('transcoded/content/b/720p/playlist.m3u8');
    expect(derived).not.toMatch(/(?:^|\/)(?:master|playlist)\.m3u8$/);
    expect(derived.endsWith('-token.m3u8')).toBe(true);
  });

  it('defensively appends the suffix to a key without the .m3u8 extension', () => {
    expect(hlsTokenManifestKey('transcoded/x/weird')).toBe(
      'transcoded/x/weird-token.m3u8',
    );
  });
});

describe('tokenizeMasterManifest', () => {
  it('rewrites every variant URI to the ABSOLUTE token URL of its token twin', () => {
    const out = tokenizeMasterManifest(MASTER_RAW, MASTER_KEY, tokenUrlFor);
    const lines = out.split('\n');
    expect(lines[3]).toBe(
      tokenUrlFor('transcoded/content/blob-1/1080p/playlist-token.m3u8'),
    );
    expect(lines[5]).toBe(
      tokenUrlFor('transcoded/content/blob-1/360p/playlist-token.m3u8'),
    );
    // No relative URI survives: a relative line under /m/<masterToken>/ would
    // resolve with the MASTER's token and 403 at the gateway.
    for (const line of lines) {
      if (line.length === 0 || line.startsWith('#')) continue;
      expect(line.startsWith('https://cdn.test/m/')).toBe(true);
    }
  });

  it('preserves comments/blank lines verbatim and passes absolute lines through', () => {
    const withAbsolute =
      MASTER_RAW + 'https://external.example.org/live/master.m3u8\n';
    const out = tokenizeMasterManifest(withAbsolute, MASTER_KEY, tokenUrlFor);
    const lines = out.split('\n');
    expect(lines[0]).toBe('#EXTM3U');
    expect(lines[2]).toBe(
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
    );
    expect(out).toContain('https://external.example.org/live/master.m3u8');
  });

  it('is deterministic — identical input yields byte-identical output', () => {
    const a = tokenizeMasterManifest(MASTER_RAW, MASTER_KEY, tokenUrlFor);
    const b = tokenizeMasterManifest(MASTER_RAW, MASTER_KEY, tokenUrlFor);
    expect(a).toBe(b);
  });
});

describe('tokenizeVariantPlaylist', () => {
  it('rewrites EVERY segment URI to an absolute token URL', () => {
    const out = tokenizeVariantPlaylist(VARIANT_RAW, VARIANT_KEY, tokenUrlFor);
    const lines = out.split('\n');
    expect(lines[5]).toBe(
      tokenUrlFor('transcoded/content/blob-1/1080p/segment-00000.ts'),
    );
    expect(lines[7]).toBe(
      tokenUrlFor('transcoded/content/blob-1/1080p/segment-00001.ts'),
    );
    for (const line of lines) {
      if (line.length === 0 || line.startsWith('#')) continue;
      expect(line.startsWith('https://cdn.test/m/')).toBe(true);
    }
  });

  it('tokenizes the URI attribute of EXT-X-MAP and EXT-X-KEY tags in place', () => {
    const withMapAndKey = [
      '#EXTM3U',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-KEY:METHOD=AES-128,URI="enc.key",IV=0x1234',
      '#EXTINF:6.000000,',
      'segment-00000.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const out = tokenizeVariantPlaylist(withMapAndKey, VARIANT_KEY, tokenUrlFor);
    expect(out).toContain(
      '#EXT-X-MAP:URI="' +
        tokenUrlFor('transcoded/content/blob-1/1080p/init.mp4') +
        '"',
    );
    expect(out).toContain(
      '#EXT-X-KEY:METHOD=AES-128,URI="' +
        tokenUrlFor('transcoded/content/blob-1/1080p/enc.key') +
        '",IV=0x1234',
    );
  });

  it('passes absolute segment URIs and absolute EXT-X-KEY URIs through verbatim', () => {
    const withAbsolute = [
      '#EXT-X-KEY:METHOD=AES-128,URI="https://kms.example.org/k1"',
      '#EXTINF:6.000000,',
      'https://external.example.org/seg-0.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const out = tokenizeVariantPlaylist(withAbsolute, VARIANT_KEY, tokenUrlFor);
    expect(out).toContain('URI="https://kms.example.org/k1"');
    expect(out).toContain('https://external.example.org/seg-0.ts');
  });

  it('preserves comment tags, blank lines, and line order verbatim', () => {
    const out = tokenizeVariantPlaylist(VARIANT_RAW, VARIANT_KEY, tokenUrlFor);
    const lines = out.split('\n');
    expect(lines[0]).toBe('#EXTM3U');
    expect(lines[2]).toBe('#EXT-X-TARGETDURATION:6');
    expect(lines[8]).toBe('#EXT-X-ENDLIST');
    expect(lines[9]).toBe('');
    expect(lines).toHaveLength(VARIANT_RAW.split('\n').length);
  });

  it('is deterministic — identical input yields byte-identical output', () => {
    const a = tokenizeVariantPlaylist(VARIANT_RAW, VARIANT_KEY, tokenUrlFor);
    const b = tokenizeVariantPlaylist(VARIANT_RAW, VARIANT_KEY, tokenUrlFor);
    expect(a).toBe(b);
  });
});

describe('hasTokenHlsManifests — cheap legacy detection', () => {
  const rendition = (overrides: Partial<MediaRendition> = {}): MediaRendition => ({
    height: 720,
    width: 1280,
    bitrateKbps: 2500,
    codec: 'avc1.4d401f',
    playlistKey: 'transcoded/content/b/720p/playlist.m3u8',
    segmentCount: 3,
    durationSeconds: 18,
    ...overrides,
  });

  it('true when EVERY rendition carries a tokenPlaylistKey', () => {
    expect(
      hasTokenHlsManifests([
        rendition({ tokenPlaylistKey: 'transcoded/content/b/720p/playlist-token.m3u8' }),
        rendition({
          playlistKey: 'transcoded/content/b/360p/playlist.m3u8',
          tokenPlaylistKey: 'transcoded/content/b/360p/playlist-token.m3u8',
        }),
      ]),
    ).toBe(true);
  });

  it('false for a legacy asset (renditions without the marker)', () => {
    expect(hasTokenHlsManifests([rendition(), rendition()])).toBe(false);
  });

  it('false when only SOME renditions carry the marker (partial authoring never marks, but stay defensive)', () => {
    expect(
      hasTokenHlsManifests([
        rendition({ tokenPlaylistKey: 'transcoded/content/b/720p/playlist-token.m3u8' }),
        rendition(),
      ]),
    ).toBe(false);
  });

  it('false for empty / null / undefined rendition lists', () => {
    expect(hasTokenHlsManifests([])).toBe(false);
    expect(hasTokenHlsManifests(null)).toBe(false);
    expect(hasTokenHlsManifests(undefined)).toBe(false);
  });
});
