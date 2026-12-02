/**
 * Session 8.1 Track B — chunked / resumable upload for live-preview
 * recordings.
 *
 * These tests mock `recordings-api` (init/complete/abort) and the
 * global `fetch` so the uploader can be exercised end-to-end under
 * jsdom without touching the network. The four cases in this file
 * are the spec-mandated coverage:
 *   1. 25 MB blob → 4 parts, calls init + 4 PUTs + complete.
 *   2. A part that fails 4 attempts in a row → uploader gives up
 *      after `maxRetriesPerPart` retries and calls abort.
 *   3. `onProgress` reports cumulative bytes per part completion.
 *   4. `AbortSignal` honoured: aborting mid-upload calls
 *      `abortMultipartRecording` and rejects with `AbortError`.
 */

import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';

vi.mock('@/lib/recordings-api', () => ({
  initMultipartRecording: vi.fn(),
  completeMultipartRecording: vi.fn(),
  abortMultipartRecording: vi.fn(),
}));

import { uploadRecordingChunked } from '../recording-uploader';
import { useAuthStore } from '@/stores/authStore';
import {
  abortMultipartRecording,
  completeMultipartRecording,
  initMultipartRecording,
} from '@/lib/recordings-api';

const mockedInit = initMultipartRecording as unknown as Mock;
const mockedComplete = completeMultipartRecording as unknown as Mock;
const mockedAbort = abortMultipartRecording as unknown as Mock;

const PART_SIZE_8MB = 8 * 1024 * 1024;

function makeBlob(sizeBytes: number, type = 'video/webm'): Blob {
  // Build a real-ish buffer so `Blob.prototype.slice` reports correct
  // sizes. jsdom's Blob honours the byte view length faithfully.
  const buf = new Uint8Array(sizeBytes);
  return new Blob([buf], { type });
}

interface MockedFetchCall {
  url: string;
  method: string;
  bodySize: number;
}

function mockFetchWithEtag(): {
  fetchMock: Mock;
  calls: MockedFetchCall[];
} {
  const calls: MockedFetchCall[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const body = (init?.body ?? null) as Blob | null;
    calls.push({
      url,
      method: init?.method ?? 'GET',
      bodySize: body ? body.size : 0,
    });
    return new Response('', {
      status: 200,
      headers: { etag: '"etag-' + url + '"' },
    });
  });
  return { fetchMock, calls };
}

beforeEach(() => {
  mockedInit.mockReset();
  mockedComplete.mockReset();
  mockedAbort.mockReset();
  // Default: complete + abort succeed silently.
  mockedComplete.mockResolvedValue({
    id: 'rec-1',
    organizationId: 'org-1',
    designerUserId: 'user-1',
    name: 'Test',
    targetScreenIds: [],
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    durationMs: null,
    sizeBytes: null,
    mimeType: null,
    storageKey: null,
    thumbnailStorageKey: null,
    status: 'processing',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  mockedAbort.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('uploadRecordingChunked — Session 8.1 Track B', () => {
  it('sends no parts after a workspace switch during init and keeps cleanup bound to the original workspace', async () => {
    const original = useAuthStore.getState();
    const state = { ...original, user: { id: 'owner-a' } as NonNullable<typeof original.user>, accessToken: 'synthetic-a', activeOrgId: 'workspace-a' };
    const getState = vi.spyOn(useAuthStore, 'getState').mockImplementation(() => state);
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const expectedAuthContext = { userId: 'owner-a', organizationId: 'workspace-a' };
    mockedInit.mockImplementationOnce(async () => {
      state.activeOrgId = 'workspace-b';
      return { recordingId: 'owned-a', uploadId: 'upload-a', partSize: PART_SIZE_8MB, partUrls: ['https://storage.invalid/owned-a'] };
    });
    try {
      await expect(uploadRecordingChunked({ recordingBlob: makeBlob(128), mimeType: 'video/webm', expectedAuthContext })).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
      expect(fetch).not.toHaveBeenCalled();
      expect(mockedComplete).not.toHaveBeenCalled();
      const initCall = mockedInit.mock.calls[0];
      const abortCall = mockedAbort.mock.calls[0];
      assert.isDefined(initCall);
      assert.isDefined(abortCall);
      expect(initCall[1]).toEqual({ expectedAuthContext });
      expect(abortCall[2]).toEqual({ expectedAuthContext });
    } finally { getState.mockRestore(); }
  });

  it('splits a 25 MiB blob into 4 parts (3×8 MiB + 1 trailing) and calls init + 4 PUTs + complete', async () => {
    const totalBytes = 25 * 1024 * 1024;
    mockedInit.mockResolvedValue({
      recordingId: 'rec-1',
      uploadId: 'upload-1',
      partUrls: [
        'https://s3.example/part/1',
        'https://s3.example/part/2',
        'https://s3.example/part/3',
        'https://s3.example/part/4',
      ],
      partSize: PART_SIZE_8MB,
    });
    const { fetchMock, calls } = mockFetchWithEtag();
    vi.stubGlobal('fetch', fetchMock);

    const blob = makeBlob(totalBytes);
    const result = await uploadRecordingChunked({
      recordingBlob: blob,
      mimeType: 'video/webm',
    });

    expect(result.recordingId).toBe('rec-1');
    expect(mockedInit).toHaveBeenCalledTimes(1);
    const initCall = mockedInit.mock.calls[0];
    assert.isDefined(initCall);
    expect(initCall[0]).toMatchObject({
      totalBytes,
      partSize: PART_SIZE_8MB,
      mimeType: 'video/webm',
    });

    expect(calls).toHaveLength(4);
    const sizes = calls.map((c) => c.bodySize).sort((a, b) => a - b);
    // Three full parts + one trailing 1 MiB part.
    expect(sizes).toEqual([
      1 * 1024 * 1024,
      PART_SIZE_8MB,
      PART_SIZE_8MB,
      PART_SIZE_8MB,
    ]);
    for (const c of calls) {
      expect(c.method).toBe('PUT');
    }

    // Complete called with the assembled parts list (order matters).
    expect(mockedComplete).toHaveBeenCalledTimes(1);
    const completeCall = mockedComplete.mock.calls[0];
    assert.isDefined(completeCall);
    expect(completeCall[0]).toBe('rec-1');
    expect(completeCall[1].uploadId).toBe('upload-1');
    expect(completeCall[1].parts).toHaveLength(4);
    expect(completeCall[1].parts.map((p: { partNumber: number }) => p.partNumber)).toEqual(
      [1, 2, 3, 4],
    );
    for (const p of completeCall[1].parts as Array<{ etag: string }>) {
      expect(p.etag).toMatch(/^"etag-https:\/\/s3\.example\/part\/\d+"$/);
    }

    // Abort NOT called on the success path.
    expect(mockedAbort).not.toHaveBeenCalled();
  });

  it('fails after 3 retries (4 attempts total) on a permanently-flaky part and calls abortMultipartRecording', { timeout: 15_000 }, async () => {
    // 16 MiB → 2 parts.
    const totalBytes = 16 * 1024 * 1024;
    mockedInit.mockResolvedValue({
      recordingId: 'rec-2',
      uploadId: 'upload-2',
      partUrls: ['https://s3.example/part/A', 'https://s3.example/part/B'],
      partSize: PART_SIZE_8MB,
    });

    let attemptsForA = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/A')) {
        attemptsForA += 1;
        // Always 5xx — retry-eligible but never recovers.
        return new Response('boom', {
          status: 503,
          statusText: 'Service Unavailable',
        });
      }
      return new Response('', {
        status: 200,
        headers: { etag: '"etag-B"' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const blob = makeBlob(totalBytes);
    await expect(
      uploadRecordingChunked({
        recordingBlob: blob,
        mimeType: 'video/webm',
        // parallelism = 1 keeps the attempt count for A deterministic.
        parallelism: 1,
        maxRetriesPerPart: 3,
      }),
    ).rejects.toThrow();

    // 1 initial + 3 retries = 4 total attempts on the bad part.
    expect(attemptsForA).toBe(4);
    expect(mockedComplete).not.toHaveBeenCalled();
    expect(mockedAbort).toHaveBeenCalledTimes(1);
    const abortCall = mockedAbort.mock.calls[0];
    assert.isDefined(abortCall);
    expect(abortCall[0]).toBe('rec-2');
    expect(abortCall[1]).toEqual({ uploadId: 'upload-2' });
  });

  it('reports cumulative bytes through onProgress as each part finishes', async () => {
    const totalBytes = 16 * 1024 * 1024; // 2 parts
    mockedInit.mockResolvedValue({
      recordingId: 'rec-3',
      uploadId: 'upload-3',
      partUrls: ['https://s3.example/p/1', 'https://s3.example/p/2'],
      partSize: PART_SIZE_8MB,
    });
    const { fetchMock } = mockFetchWithEtag();
    vi.stubGlobal('fetch', fetchMock);

    const progressEvents: Array<{ loaded: number; total: number }> = [];
    const blob = makeBlob(totalBytes);

    await uploadRecordingChunked({
      recordingBlob: blob,
      mimeType: 'video/webm',
      // parallelism = 1 so progress order is deterministic.
      parallelism: 1,
      onProgress: (loaded, total) => {
        progressEvents.push({ loaded, total });
      },
    });

    expect(progressEvents).toEqual([
      { loaded: PART_SIZE_8MB, total: totalBytes },
      { loaded: PART_SIZE_8MB * 2, total: totalBytes },
    ]);
  });

  it('honours AbortSignal: aborting mid-upload calls abortMultipartRecording and throws AbortError', async () => {
    const totalBytes = 24 * 1024 * 1024; // 3 parts
    mockedInit.mockResolvedValue({
      recordingId: 'rec-4',
      uploadId: 'upload-4',
      partUrls: [
        'https://s3.example/p/x1',
        'https://s3.example/p/x2',
        'https://s3.example/p/x3',
      ],
      partSize: PART_SIZE_8MB,
    });

    const controller = new AbortController();
    let firstPartStarted = false;

    // Fetch resolves after a small delay so we can abort mid-flight,
    // and rejects with an AbortError when the signal triggers.
    const fetchMock = vi.fn(
      (url: string, init?: RequestInit): Promise<Response> => {
        return new Promise<Response>((resolve, reject) => {
          if (!firstPartStarted) {
            firstPartStarted = true;
            // Abort once the first PUT has actually started so we exercise
            // the mid-upload abort path rather than the pre-init guard.
            queueMicrotask(() => controller.abort());
          }
          const signal = init?.signal as AbortSignal | undefined;
          const onAbort = (): void => {
            const err = new DOMException('Aborted', 'AbortError');
            reject(err);
          };
          if (signal) {
            if (signal.aborted) {
              onAbort();
              return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
          }
          // Slow path: resolve only if we don't get aborted first.
          setTimeout(() => {
            resolve(
              new Response('', {
                status: 200,
                headers: { etag: '"etag-' + url + '"' },
              }),
            );
          }, 500);
        });
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const blob = makeBlob(totalBytes);
    await expect(
      uploadRecordingChunked({
        recordingBlob: blob,
        mimeType: 'video/webm',
        parallelism: 1,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(mockedAbort).toHaveBeenCalledTimes(1);
    const abortCall = mockedAbort.mock.calls[0];
    assert.isDefined(abortCall);
    expect(abortCall[0]).toBe('rec-4');
    expect(mockedComplete).not.toHaveBeenCalled();
  });
});
