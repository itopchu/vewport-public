import { assert, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

/**
 * Phase B — unit test for the player-side SnapshotCapturer.
 *
 * What we're guarding:
 *   - The capture loop only runs while the page is visible, online, and
 *     a content kind is selected — never when paused.
 *   - Identical JPEG bytes (same SHA-256) short-circuit and skip the PUT
 *     entirely so a static design doesn't burn upload bandwidth.
 *   - Livestream content emits a `unavailable_cors` sentinel once per
 *     content swap and stops trying to encode (Phase C's ffmpeg worker
 *     handles those frames server-side).
 *   - onContentSwapped() resets the per-swap sentinel so the next
 *     content change re-emits sentinels if appropriate.
 *
 * Strategy: mock html-to-image and api so the test exercises the loop
 * logic without touching the DOM-rasterization or HTTP paths. The browser
 * Window is replaced with a minimal shim controlled by the test.
 */

// ---- Mocks --------------------------------------------------------------

vi.mock('../../utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// jsdom's Blob doesn't implement arrayBuffer() in this version, so we
// hand-roll a Blob-shaped object the capturer can consume.
function fakeBlob(bytes: Uint8Array): Blob {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return {
    size: bytes.byteLength,
    type: 'image/jpeg',
    arrayBuffer: async () => buf,
    slice: () => fakeBlob(bytes),
    stream: () => { throw new Error('stream not implemented in test'); },
    text: async () => '',
  } as unknown as Blob;
}

vi.mock('html-to-image', () => ({
  toBlob: vi.fn(async () => fakeBlob(new Uint8Array([1, 2, 3, 4, 5]))),
}));

vi.mock('../../utils/api', () => ({
  requestSnapshotUploadUrl: vi.fn(async () => ({
    uploadUrl: 'https://signed.example/put',
    key: 'org/o/screens/s/snapshot.jpg',
    contentType: 'image/jpeg',
    maxBytes: 60_000,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })),
  commitSnapshot: vi.fn(async () => ({ skipped: false, updatedAt: new Date().toISOString() })),
  describeError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

// ---- Window/document shim -----------------------------------------------

interface FakeListeners {
  document: Map<string, Set<() => void>>;
  window: Map<string, Set<() => void>>;
}

function buildWindowShim(): {
  win: Window & typeof globalThis;
  setVisibility: (v: 'visible' | 'hidden') => void;
  setOnline: (online: boolean) => void;
  putResponses: Array<{ ok: boolean; status: number }>;
} {
  const listeners: FakeListeners = {
    document: new Map(),
    window: new Map(),
  };
  let visibility: 'visible' | 'hidden' = 'visible';
  let online = true;
  const putResponses: Array<{ ok: boolean; status: number }> = [];
  // crypto.subtle.digest — minimal hash function returning deterministic bytes
  // derived from the input length + first byte. Good enough for the test:
  // identical input → identical "hash".
  const fakeDigest = async (_alg: string, buf: ArrayBuffer): Promise<ArrayBuffer> => {
    const bytes = new Uint8Array(buf);
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) out[i] = (bytes.length + i + (bytes[0] ?? 0)) & 0xff;
    return out.buffer;
  };
  const fetchImpl: Mock = vi.fn(async () => {
    const res = putResponses.shift() ?? { ok: true, status: 200 };
    return { ok: res.ok, status: res.status } as unknown as Response;
  });

  const win = {
    document: {
      get visibilityState(): 'visible' | 'hidden' {
        return visibility;
      },
      addEventListener: (event: string, fn: () => void): void => {
        const set = listeners.document.get(event) ?? new Set();
        set.add(fn);
        listeners.document.set(event, set);
      },
      removeEventListener: (event: string, fn: () => void): void => {
        listeners.document.get(event)?.delete(fn);
      },
    },
    navigator: {
      get onLine(): boolean {
        return online;
      },
    },
    addEventListener: (event: string, fn: () => void): void => {
      const set = listeners.window.get(event) ?? new Set();
      set.add(fn);
      listeners.window.set(event, set);
    },
    removeEventListener: (event: string, fn: () => void): void => {
      listeners.window.get(event)?.delete(fn);
    },
    crypto: {
      subtle: { digest: fakeDigest },
    },
    fetch: fetchImpl,
  } as unknown as Window & typeof globalThis;

  return {
    win,
    setVisibility: (v) => {
      visibility = v;
    },
    setOnline: (o) => {
      online = o;
    },
    putResponses,
  };
}

// Tiny fake content-root element with non-zero dimensions so the
// capturer doesn't bail on the visibility check.
function makeFakeRoot(): HTMLElement {
  return {
    clientWidth: 1920,
    clientHeight: 1080,
  } as unknown as HTMLElement;
}

// ---- Imports under test (after the mocks) -------------------------------

import { SnapshotCapturer } from '../SnapshotCapturer';
import { requestSnapshotUploadUrl, commitSnapshot } from '../../utils/api';
import * as htmlToImage from 'html-to-image';

// Drive the private tick() directly so the test sidesteps the timer
// + microtask dance of vi.useFakeTimers. The interval-driven path is a
// thin wrapper that's exercised in the smoke-verify; the logic that
// actually matters lives inside tick().
function triggerTick(capturer: SnapshotCapturer): Promise<void> {
  return (capturer as unknown as { tick: (reason: string) => Promise<void> }).tick('test');
}

describe('SnapshotCapturer', () => {
  beforeEach(() => {
    (requestSnapshotUploadUrl as unknown as Mock).mockClear();
    (commitSnapshot as unknown as Mock).mockClear();
    (htmlToImage.toBlob as unknown as Mock).mockClear();
    (htmlToImage.toBlob as unknown as Mock).mockResolvedValue(
      fakeBlob(new Uint8Array([9, 9, 9])),
    );
  });

  it('refuses an oversized encoded JPEG before requesting an upload URL', async () => {
    const harness = buildWindowShim();
    (htmlToImage.toBlob as unknown as Mock).mockResolvedValue(fakeBlob(new Uint8Array(60_001)));
    const capturer = new SnapshotCapturer({
      screenId: 'scr-1', getContentRoot: () => makeFakeRoot(), getCurrentKind: () => 'design', win: harness.win,
    });
    capturer.start();
    await triggerTick(capturer);
    expect(requestSnapshotUploadUrl).not.toHaveBeenCalled();
    expect(commitSnapshot).not.toHaveBeenCalled();
    capturer.stop();
  });

  it('encodes, uploads, and commits when content is a design', async () => {
    const harness = buildWindowShim();
    const capturer = new SnapshotCapturer({
      screenId: 'scr-1',
      getContentRoot: () => makeFakeRoot(),
      getCurrentKind: () => 'design',
      win: harness.win,
    });
    capturer.start();
    await triggerTick(capturer);

    expect(htmlToImage.toBlob).toHaveBeenCalledTimes(1);
    expect(requestSnapshotUploadUrl).toHaveBeenCalledWith('scr-1', 3);
    expect(commitSnapshot).toHaveBeenCalledTimes(1);
    const commitArgs = (commitSnapshot as unknown as Mock).mock.calls[0];
    assert.isDefined(commitArgs);
    expect(commitArgs[1].state).toBe('available');
    expect(commitArgs[1].byteSize).toBeGreaterThan(0);

    capturer.stop();
  });

  it('skips the PUT entirely when the next tick produces the same hash', async () => {
    const harness = buildWindowShim();
    const capturer = new SnapshotCapturer({
      screenId: 'scr-1',
      getContentRoot: () => makeFakeRoot(),
      getCurrentKind: () => 'design',
      win: harness.win,
    });
    capturer.start();

    await triggerTick(capturer);
    expect(commitSnapshot).toHaveBeenCalledTimes(1);

    // Same bytes (mocked blob is identical) → identical hash → skip PUT + commit.
    await triggerTick(capturer);
    expect(commitSnapshot).toHaveBeenCalledTimes(1);

    capturer.stop();
  });

  it('does NOT run while the page is hidden', async () => {
    const harness = buildWindowShim();
    harness.setVisibility('hidden');
    const capturer = new SnapshotCapturer({
      screenId: 'scr-1',
      getContentRoot: () => makeFakeRoot(),
      getCurrentKind: () => 'design',
      win: harness.win,
    });
    capturer.start();
    await triggerTick(capturer);
    expect(htmlToImage.toBlob).not.toHaveBeenCalled();
    expect(commitSnapshot).not.toHaveBeenCalled();
    capturer.stop();
  });

  it('does NOT run while offline', async () => {
    const harness = buildWindowShim();
    harness.setOnline(false);
    const capturer = new SnapshotCapturer({
      screenId: 'scr-1',
      getContentRoot: () => makeFakeRoot(),
      getCurrentKind: () => 'design',
      win: harness.win,
    });
    capturer.start();
    await triggerTick(capturer);
    expect(commitSnapshot).not.toHaveBeenCalled();
    capturer.stop();
  });

  it('emits the unavailable_cors sentinel once for livestream content and skips encoding', async () => {
    const harness = buildWindowShim();
    const capturer = new SnapshotCapturer({
      screenId: 'scr-1',
      getContentRoot: () => makeFakeRoot(),
      getCurrentKind: () => 'livestream',
      win: harness.win,
    });
    capturer.start();
    await triggerTick(capturer);
    await triggerTick(capturer);
    await triggerTick(capturer);

    // No rasterization — server-side ffmpeg handles livestream.
    expect(htmlToImage.toBlob).not.toHaveBeenCalled();
    // Exactly one sentinel commit, not one per tick.
    expect(commitSnapshot).toHaveBeenCalledTimes(1);
    const sentinelCall = (commitSnapshot as unknown as Mock).mock.calls[0];
    assert.isDefined(sentinelCall);
    expect(sentinelCall[1].state).toBe('unavailable_cors');
    capturer.stop();
  });

  it('onContentSwapped resets the per-swap sentinel suppression', async () => {
    const harness = buildWindowShim();
    const capturer = new SnapshotCapturer({
      screenId: 'scr-1',
      getContentRoot: () => makeFakeRoot(),
      getCurrentKind: () => 'livestream',
      win: harness.win,
    });
    capturer.start();

    await triggerTick(capturer);
    expect(commitSnapshot).toHaveBeenCalledTimes(1);

    // Operator swaps to a different livestream URL → onContentSwapped
    // resets state; even though kind is still 'livestream', the next
    // tick re-emits the sentinel because the suppression flag is cleared.
    capturer.onContentSwapped();
    await triggerTick(capturer);
    expect(commitSnapshot).toHaveBeenCalledTimes(2);

    capturer.stop();
  });

  it('captures the black frame for sleep content (not the livestream sentinel)', async () => {
    const harness = buildWindowShim();
    const capturer = new SnapshotCapturer({
      screenId: 'scr-1',
      getContentRoot: () => makeFakeRoot(),
      getCurrentKind: () => 'sleep',
      win: harness.win,
    });
    capturer.start();
    await triggerTick(capturer);

    // Sleep rasterizes the solid-black content root so the dashboard
    // reflects the real blanked screen instead of a stale frame — it must
    // NOT take the livestream sentinel path.
    expect(htmlToImage.toBlob).toHaveBeenCalledTimes(1);
    expect(commitSnapshot).toHaveBeenCalledTimes(1);
    const commitArgs = (commitSnapshot as unknown as Mock).mock.calls[0];
    assert.isDefined(commitArgs);
    expect(commitArgs[1].state).toBe('available');

    capturer.stop();
  });
});
