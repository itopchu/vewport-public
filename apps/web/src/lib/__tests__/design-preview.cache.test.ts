import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Design, DesignData } from '@vewport/shared-types';

// Mock the heavy DesignEngine so these tests exercise ONLY the cache /
// object-URL bookkeeping in design-preview.ts, not a real Fabric render.
// Each render yields a unique object URL so we can assert revocation.
let renderCounter = 0;
vi.mock('@vewport/design-engine', () => {
  class FakeDesignEngine {
    constructor(_el: HTMLCanvasElement, _opts: unknown) {}
    async deserialize(_data: DesignData): Promise<void> {}
    async exportAsImage(_type: string, _q?: number): Promise<Blob> {
      return new Blob(['x'], { type: 'image/jpeg' });
    }
    dispose(): void {}
  }
  return { DesignEngine: FakeDesignEngine };
});

// `getDesignPreviewUrl` is imported dynamically per-test (after the URL
// spies are installed) so a fresh module instance gives each test a clean
// module-level cache.
function freshModule(): Promise<typeof import('../design-preview')> {
  vi.resetModules();
  return import('../design-preview');
}

function makeData(): DesignData {
  return {
    width: 100,
    height: 100,
    backgroundColor: '#000',
    elements: [],
    animations: { byElementId: {} },
  } as unknown as DesignData;
}

function design(id: string, updatedAt: string): Pick<Design, 'id' | 'updatedAt' | 'canvasData'> {
  return { id, updatedAt, canvasData: makeData() } as Pick<
    Design,
    'id' | 'updatedAt' | 'canvasData'
  >;
}

describe('design-preview cache: object-URL lifecycle', () => {
  let created: string[];
  let revoked: string[];
  let origCreate: typeof URL.createObjectURL | undefined;
  let origRevoke: typeof URL.revokeObjectURL | undefined;

  beforeEach(() => {
    renderCounter = 0;
    created = [];
    revoked = [];
    // jsdom does not implement the object-URL APIs, so `vi.spyOn` can't
    // replace a missing method — assign stubs directly and restore after.
    origCreate = URL.createObjectURL;
    origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = (): string => {
      const url = 'blob:fake/' + String(renderCounter++);
      created.push(url);
      return url;
    };
    URL.revokeObjectURL = (url: string): void => {
      revoked.push(url);
    };
  });

  afterEach(() => {
    if (origCreate) URL.createObjectURL = origCreate;
    if (origRevoke) URL.revokeObjectURL = origRevoke;
    vi.restoreAllMocks();
  });

  it('revokes the prior render when the same design re-renders under a new updatedAt', async () => {
    const { getDesignPreviewUrl } = await freshModule();

    const first = await getDesignPreviewUrl(design('d1', '2026-01-01T00:00:00Z'));
    expect(first).toBe('blob:fake/0');
    expect(revoked).toEqual([]);

    // Same design id, newer updatedAt → a fresh render. The stale version's
    // object URL must be revoked, not orphaned in the Map forever.
    const second = await getDesignPreviewUrl(design('d1', '2026-02-02T00:00:00Z'));
    expect(second).toBe('blob:fake/1');
    expect(revoked).toContain('blob:fake/0');
  });

  it('caps the cache and revokes the oldest object URL on overflow', async () => {
    const { getDesignPreviewUrl } = await freshModule();

    // Render more distinct designs than the cap (64). The very first ones
    // must have been evicted AND their object URLs revoked.
    const TOTAL = 70;
    for (let i = 0; i < TOTAL; i += 1) {
      await getDesignPreviewUrl(design('d' + i, '2026-01-01T00:00:00Z'));
    }

    expect(created).toHaveLength(TOTAL);
    // At least (TOTAL - cap) of the earliest URLs were revoked.
    expect(revoked.length).toBeGreaterThanOrEqual(TOTAL - 64);
    // The earliest-created URL is one of the revoked ones.
    expect(revoked).toContain('blob:fake/0');
  });

  it('returns the cached url without re-rendering for an unchanged design', async () => {
    const { getDesignPreviewUrl } = await freshModule();
    const d = design('d1', '2026-01-01T00:00:00Z');

    const a = await getDesignPreviewUrl(d);
    const b = await getDesignPreviewUrl(d);
    expect(a).toBe(b);
    // Exactly one render happened — the second call hit the cache.
    expect(created).toHaveLength(1);
    expect(revoked).toEqual([]);
  });
});
