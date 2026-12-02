import { describe, expect, it } from 'vitest';
import type { DesignData, ScreenContentPayload } from '@vewport/shared-types';
import {
  contentRawKey,
  contentSignature,
  normalizeUrlForSignature,
} from '../content-signature';

/**
 * Unit tests for the content-identity signature (Session 6.8 player
 * efficiency). The signature must be stable across the two things that change
 * for an UNCHANGED program — the synthesized `assignedAt` and the rotating
 * presigned-URL query — while still differing for a genuine content change.
 */

function designData(srcUrl: string): DesignData {
  return {
    version: 1,
    width: 1920,
    height: 1080,
    backgroundColor: '#000000',
    canvasJSON: {
      version: '6.0.0',
      objects: [{ type: 'Image', data: { id: 'img-1' }, src: srcUrl }],
    },
    layerConfig: [],
    animationConfig: {},
    animations: null,
    metadata: { lastModified: '2026-01-01T00:00:00.000Z', engineVersion: 'test' },
  };
}

function designPayload(opts: {
  designId?: string;
  src?: string;
  assignedAt?: string;
}): ScreenContentPayload {
  return {
    kind: 'design',
    design: designData(opts.src ?? 'https://cdn.test/a.webp'),
    designId: opts.designId ?? 'design-1',
    designName: 'Welcome',
    assignedAt: opts.assignedAt ?? '2026-06-13T08:00:00.000Z',
    reason: 'assigned',
  };
}

describe('contentSignature', () => {
  it('is identical for identical content', () => {
    expect(contentSignature(designPayload({}))).toBe(contentSignature(designPayload({})));
  });

  it('ignores the synthesized assignedAt timestamp', () => {
    expect(
      contentSignature(designPayload({ assignedAt: '2026-06-13T08:00:00.000Z' })),
    ).toBe(
      contentSignature(designPayload({ assignedAt: '2026-06-13T14:30:00.000Z' })),
    );
  });

  it('ignores a rotating presigned-URL (?X-Amz-…) query on the same object', () => {
    const a = designPayload({
      src: 'https://cdn.test/a.webp?X-Amz-Signature=AAA&X-Amz-Expires=3600',
    });
    const b = designPayload({
      src: 'https://cdn.test/a.webp?X-Amz-Signature=ZZZ&X-Amz-Expires=7200',
    });
    expect(contentSignature(a)).toBe(contentSignature(b));
  });

  it('still differs when the underlying object path changes (real swap)', () => {
    const a = designPayload({ src: 'https://cdn.test/a.webp?X-Amz-Signature=AAA' });
    const b = designPayload({ src: 'https://cdn.test/b.webp?X-Amz-Signature=AAA' });
    expect(contentSignature(a)).not.toBe(contentSignature(b));
  });

  it('preserves a non-presigned query so a real embed/source change re-renders', () => {
    const a: ScreenContentPayload = {
      kind: 'livestream',
      url: 'https://www.youtube.com/embed/AAA?autoplay=1',
      assignedAt: '2026-06-13T08:00:00.000Z',
      reason: 'assigned',
    };
    const b: ScreenContentPayload = {
      ...a,
      url: 'https://www.youtube.com/embed/BBB?autoplay=1',
    };
    expect(contentSignature(a)).not.toBe(contentSignature(b));
  });

  it('ignores the rotating capability params (org/exp/sig) on player-hls URLs', () => {
    // Two resolves of the SAME asset: only the capability query rotated.
    const a = designPayload({
      src: 'https://api.test/v1/media/player-hls/asset-1/master.m3u8?org=org-1&exp=1700000000&sig=AAA',
    });
    const b = designPayload({
      src: 'https://api.test/v1/media/player-hls/asset-1/master.m3u8?org=org-2&exp=1700009999&sig=ZZZ',
    });
    expect(contentSignature(a)).toBe(contentSignature(b));
  });

  it('never strips org/exp/sig from a non-player-hls URL (params may be meaningful there)', () => {
    const a: ScreenContentPayload = {
      kind: 'livestream',
      url: 'https://embed.example.com/watch?org=acme&channel=1',
      assignedAt: '2026-06-13T08:00:00.000Z',
      reason: 'assigned',
    };
    const b: ScreenContentPayload = {
      ...a,
      url: 'https://embed.example.com/watch?org=globex&channel=1',
    };
    expect(contentSignature(a)).not.toBe(contentSignature(b));
  });

  it('preserves non-capability params on a player-hls URL (a real source change re-renders)', () => {
    const a = designPayload({
      src: 'https://api.test/v1/media/player-hls/asset-1/master.m3u8?org=o&exp=1&sig=s&rendition=720p',
    });
    const b = designPayload({
      src: 'https://api.test/v1/media/player-hls/asset-1/master.m3u8?org=o&exp=1&sig=s&rendition=1080p',
    });
    expect(contentSignature(a)).not.toBe(contentSignature(b));
  });

  it('still differs when the player-hls asset path itself changes', () => {
    const a = designPayload({
      src: 'https://api.test/v1/media/player-hls/asset-1/master.m3u8?org=o&exp=1&sig=s',
    });
    const b = designPayload({
      src: 'https://api.test/v1/media/player-hls/asset-2/master.m3u8?org=o&exp=1&sig=s',
    });
    expect(contentSignature(a)).not.toBe(contentSignature(b));
  });

  it('differs when the active design changes', () => {
    expect(contentSignature(designPayload({ designId: 'design-1' }))).not.toBe(
      contentSignature(designPayload({ designId: 'design-2' })),
    );
  });

  it('differs across content kinds', () => {
    const livestream: ScreenContentPayload = {
      kind: 'livestream',
      url: 'https://stream.test/live.m3u8',
      assignedAt: '2026-06-13T08:00:00.000Z',
      reason: 'assigned',
    };
    expect(contentSignature(designPayload({}))).not.toBe(contentSignature(livestream));
  });
});

/**
 * Sprint 4.3 — the raw byte-identity key that classifies a FORCED refresh:
 * equal raw keys ⇒ nothing rotated ⇒ skip entirely; equal signature but
 * different raw keys ⇒ only signed-URL material rotated ⇒ patch in place.
 */
describe('contentRawKey', () => {
  it('is identical for identical content', () => {
    expect(contentRawKey(designPayload({}))).toBe(contentRawKey(designPayload({})));
  });

  it('ignores the synthesized assignedAt timestamp (like the signature)', () => {
    expect(
      contentRawKey(designPayload({ assignedAt: '2026-06-13T08:00:00.000Z' })),
    ).toBe(
      contentRawKey(designPayload({ assignedAt: '2026-06-13T14:30:00.000Z' })),
    );
  });

  it('DIFFERS on an X-Amz rotation the signature normalises out', () => {
    const a = designPayload({
      src: 'https://cdn.test/a.webp?X-Amz-Signature=AAA&X-Amz-Expires=3600',
    });
    const b = designPayload({
      src: 'https://cdn.test/a.webp?X-Amz-Signature=ZZZ&X-Amz-Expires=7200',
    });
    expect(contentSignature(a)).toBe(contentSignature(b)); // identity equal…
    expect(contentRawKey(a)).not.toBe(contentRawKey(b)); // …bytes rotated
  });

  it('DIFFERS on a player-hls capability rotation the signature normalises out', () => {
    const a = designPayload({
      src: 'https://api.test/v1/media/player-hls/asset-1/master.m3u8?org=org-1&exp=1700000000&sig=AAA',
    });
    const b = designPayload({
      src: 'https://api.test/v1/media/player-hls/asset-1/master.m3u8?org=org-1&exp=1700009999&sig=ZZZ',
    });
    expect(contentSignature(a)).toBe(contentSignature(b));
    expect(contentRawKey(a)).not.toBe(contentRawKey(b));
  });

  it('raw-key equality implies signature equality (strips a strict subset)', () => {
    const a = designPayload({
      src: 'https://cdn.test/a.webp?X-Amz-Signature=AAA',
      assignedAt: '2026-06-13T08:00:00.000Z',
    });
    const b = designPayload({
      src: 'https://cdn.test/a.webp?X-Amz-Signature=AAA',
      assignedAt: '2026-06-13T14:30:00.000Z',
    });
    expect(contentRawKey(a)).toBe(contentRawKey(b));
    expect(contentSignature(a)).toBe(contentSignature(b));
  });
});

/**
 * The exported single-URL normalizer (extracted for the livestream in-place
 * reconcile) — pinned BOTH directly and against `contentSignature`, so its
 * behavior can never drift from what the signature does to the same string.
 */
describe('normalizeUrlForSignature', () => {
  it('strips a presigned X-Amz query whole', () => {
    expect(
      normalizeUrlForSignature(
        'https://cdn.test/a.webp?X-Amz-Signature=AAA&X-Amz-Expires=3600',
      ),
    ).toBe('https://cdn.test/a.webp');
  });

  it('strips ONLY org/exp/sig on player-hls URLs, preserving every other param', () => {
    expect(
      normalizeUrlForSignature(
        'https://api.test/v1/media/player-hls/asset-1/playlist?org=o&key=transcoded%2Fx&exp=1&sig=s',
      ),
    ).toBe(
      'https://api.test/v1/media/player-hls/asset-1/playlist?key=transcoded%2Fx',
    );
    expect(
      normalizeUrlForSignature(
        'https://api.test/v1/media/player-hls/asset-1/master.m3u8?org=o&exp=1&sig=s',
      ),
    ).toBe('https://api.test/v1/media/player-hls/asset-1/master.m3u8');
  });

  it('preserves a non-presigned query and returns query-less URLs verbatim', () => {
    expect(
      normalizeUrlForSignature('https://www.youtube.com/embed/AAA?autoplay=1'),
    ).toBe('https://www.youtube.com/embed/AAA?autoplay=1');
    expect(normalizeUrlForSignature('https://stream.test/live.m3u8')).toBe(
      'https://stream.test/live.m3u8',
    );
  });

  it('never strips org/exp/sig from a non-player-hls URL', () => {
    expect(
      normalizeUrlForSignature('https://embed.example.com/watch?org=acme&channel=1'),
    ).toBe('https://embed.example.com/watch?org=acme&channel=1');
  });

  it('PARITY: two URLs sign identically under contentSignature iff their normalized forms are equal', () => {
    const cases: Array<[string, string, boolean]> = [
      // presign rotation → equal
      [
        'https://cdn.test/a.webp?X-Amz-Signature=AAA',
        'https://cdn.test/a.webp?X-Amz-Expires=1',
        true,
      ],
      // different object path → different
      [
        'https://cdn.test/a.webp?X-Amz-Signature=AAA',
        'https://cdn.test/b.webp?X-Amz-Signature=AAA',
        false,
      ],
      // capability rotation → equal
      [
        'https://api.test/v1/media/player-hls/x/master.m3u8?org=1&exp=2&sig=3',
        'https://api.test/v1/media/player-hls/x/master.m3u8?org=9&exp=8&sig=7',
        true,
      ],
      // non-capability param change on a player-hls URL → different
      [
        'https://api.test/v1/media/player-hls/x/master.m3u8?org=1&exp=2&sig=3&rendition=720p',
        'https://api.test/v1/media/player-hls/x/master.m3u8?org=1&exp=2&sig=3&rendition=1080p',
        false,
      ],
      // org param elsewhere is meaningful → different
      [
        'https://embed.example.com/watch?org=acme',
        'https://embed.example.com/watch?org=globex',
        false,
      ],
    ];
    for (const [a, b, equal] of cases) {
      const payloadA: ScreenContentPayload = {
        kind: 'livestream',
        url: a,
        assignedAt: '2026-07-16T00:00:00.000Z',
        reason: 'assigned',
      };
      const payloadB: ScreenContentPayload = { ...payloadA, url: b };
      expect(
        normalizeUrlForSignature(a) === normalizeUrlForSignature(b),
        a + ' vs ' + b + ' (normalizer)',
      ).toBe(equal);
      expect(
        contentSignature(payloadA) === contentSignature(payloadB),
        a + ' vs ' + b + ' (signature)',
      ).toBe(equal);
    }
  });
});
