import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { MediaAsset, StorageUsage } from '@vewport/shared-types';
import enMessages from '../../../../messages/en.json';
vi.mock('@/lib/env', () => ({ env: { apiBaseUrl: 'https://api.invalid/v1' } }));

type FixtureAuth = { user: { id: string } | null; activeOrgId: string | null; accessToken: string | null };
const auth = vi.hoisted(() => ({
  state: { user: { id: 'owner-a' }, activeOrgId: 'workspace-a', accessToken: 'synthetic-a' } as FixtureAuth,
  listeners: new Set<(state: FixtureAuth, previous: FixtureAuth) => void>(),
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: {
  getState: () => auth.state,
  subscribe: (listener: (state: FixtureAuth, previous: FixtureAuth) => void) => {
    auth.listeners.add(listener); return () => { auth.listeners.delete(listener); };
  },
} }));
function switchAuth(patch: Partial<FixtureAuth>): void {
  const previous = auth.state; auth.state = { ...previous, ...patch };
  for (const listener of auth.listeners) listener(auth.state, previous);
}

function renderWithIntl(ui: React.ReactElement): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

// Mock the media API BEFORE importing the component under test — the
// dropzone calls `uploadMedia` directly (no TanStack Query layer), so every
// test drives it through this mock and asserts on how it was called.
vi.mock('@/lib/media-api', () => ({
  PRESIGNED_UPLOAD_THRESHOLD_BYTES: 200 * 1024 * 1024,
  uploadMedia: vi.fn(),
  recoverUploadedMedia: vi.fn(),
  repairUploadedMediaTags: vi.fn(),
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { UploadDropzone } from '../UploadDropzone';
import * as mediaApi from '@/lib/media-api';
import { notify } from '@/lib/notify';
import { ApiError } from '@/lib/api-client';

const uploadMediaMock = mediaApi.uploadMedia as unknown as Mock;
const notifyErrorMock = notify.error as unknown as Mock;

function makeFile(name: string, sizeBytes: number, type = 'image/png'): File {
  return new File([new Uint8Array(sizeBytes)], name, { type });
}

function makeAsset(id: string, fileName: string): MediaAsset {
  return {
    id,
    fileName,
    originalName: fileName,
    mediaType: 'image',
    mimeType: 'image/png',
    fileSize: 1024,
    width: null,
    height: null,
    duration: null,
    url: 'https://cdn.example/x.png',
    thumbnailUrl: null,
    status: 'ready',
    tags: [],
    optimizedVariants: null,
    disabledAt: null,
    disabledReason: null,
    folderId: null,
  } as unknown as MediaAsset;
}

/** Simulates a user selecting file(s) via the hidden react-dropzone input. */
async function dropFiles(getByTestId: (id: string) => HTMLElement, files: File[]): Promise<void> {
  const input = getByTestId('media-upload-input') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files } });
  });
}

beforeEach(() => {
  auth.state = { user: { id: 'owner-a' }, activeOrgId: 'workspace-a', accessToken: 'synthetic-a' };
  uploadMediaMock.mockReset();
  vi.mocked(mediaApi.recoverUploadedMedia).mockReset();
  vi.mocked(mediaApi.repairUploadedMediaTags).mockReset();
  notifyErrorMock.mockClear();
});

async function retryFailed(view: ReturnType<typeof render>): Promise<void> {
  await act(async () => {
    if (!view.queryByTestId('media-upload-retry')) fireEvent.click(view.getByTestId('media-upload-tray-toggle'));
    fireEvent.click(view.getByTestId('media-upload-retry'));
  });
}

describe('UploadDropzone known identity and account continuation', () => {
  it('cancels a queued controlled recovery on the server when a slot becomes available', async () => {
    const intent = { clientNonce: 'd2bdd84c-b42e-4cbb-8055-9d24bc7924b1', grantId: '2d41e0c8-c87f-415a-bd42-a9b4b781099c', reservationAttempted: true };
    const release: Array<() => void> = [];
    let attempts = 0;
    uploadMediaMock.mockImplementation((file: File, options: { controlledIntent?: { cancelRequested?: boolean } }) => {
      if (file.name === 'held.png') {
        if (++attempts === 1) return Promise.reject(new ApiError(409, 'CONTROLLED_UPLOAD_UNCONFIRMED', 'Keep the original intent.', { intent }));
        expect(options.controlledIntent?.cancelRequested).toBe(true);
        return Promise.reject(new ApiError(0, 'UPLOAD_ABORTED', 'Upload cancellation is confirmed.', null));
      }
      return new Promise(resolve => release.push(() => resolve({ asset: makeAsset('synthetic', file.name), duplicate: false })));
    });
    const view = renderWithIntl(<UploadDropzone />);
    await dropFiles(view.getByTestId, [makeFile('held.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1));
    await dropFiles(view.getByTestId, ['a', 'b', 'c'].map(name => makeFile(name + '.png', 1024)));
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(4));
    await retryFailed(view);
    const row = view.getAllByTestId('media-upload-progress').find(item => item.textContent?.includes('held.png'))!;
    await act(async () => fireEvent.click(row.querySelector('[data-testid="media-upload-cancel"]')!));
    expect(row.getAttribute('data-upload-status')).toBe('queued');
    await act(async () => release[0]!());
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(5));
    await waitFor(() => expect(row.getAttribute('data-upload-status')).toBe('cancelled'));
  });

  it('retains a controlled cancellation intent and marks confirmed Retry as cancelled', async () => {
    const intent = { clientNonce: 'd2bdd84c-b42e-4cbb-8055-9d24bc7924b1', grantId: '2d41e0c8-c87f-415a-bd42-a9b4b781099c', reservationAttempted: true, cancelRequested: true };
    uploadMediaMock.mockRejectedValueOnce(new ApiError(409, 'CONTROLLED_UPLOAD_CANCELLATION_PENDING', 'Cancellation requested; cleanup pending.', { intent }));
    uploadMediaMock.mockRejectedValueOnce(new ApiError(0, 'UPLOAD_ABORTED', 'Upload cancellation is confirmed.', null));
    const view = renderWithIntl(<UploadDropzone />);
    await dropFiles(view.getByTestId, [makeFile('menu.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1));
    await retryFailed(view);
    await waitFor(() => expect(view.getByTestId('media-upload-tray-summary').textContent).toContain('1 cancelled'));
    expect(uploadMediaMock.mock.calls[1]?.[1]).toEqual(expect.objectContaining({ controlledIntent: intent }));
  });

  it('does not label an unconfirmed server cancellation as cancelled after a Cancel click', async () => {
    const intent = { clientNonce: 'd2bdd84c-b42e-4cbb-8055-9d24bc7924b1', grantId: '2d41e0c8-c87f-415a-bd42-a9b4b781099c', reservationAttempted: true, cancelRequested: true };
    uploadMediaMock.mockImplementation((_file: File, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new ApiError(409, 'CONTROLLED_UPLOAD_CANCELLATION_UNCONFIRMED', 'Cancellation is not confirmed.', { intent })));
    }));
    const view = renderWithIntl(<UploadDropzone />);
    await dropFiles(view.getByTestId, [makeFile('menu.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1));
    await act(async () => fireEvent.click(view.getByTestId('media-upload-cancel')));
    await waitFor(() => expect(view.getByTestId('media-upload-progress').getAttribute('data-upload-status')).toBe('error'));
    expect(view.getByText('Cancellation is not confirmed.')).toBeTruthy();
  });

  const mediaId = '08d41cb8-cff0-4fd6-a004-a447d3f70788';
  const uncertain = () => new ApiError(409, 'UPLOAD_FINALIZATION_UNCONFIRMED', 'Check the original upload.', { mediaId });

  async function realBoundary(mode: 'uncertain-finalize' | 'missing-mime') {
    const actual = await vi.importActual<typeof import('@/lib/media-api')>('@/lib/media-api');
    vi.mocked(mediaApi.uploadMedia).mockImplementation(actual.uploadMedia);
    vi.mocked(mediaApi.recoverUploadedMedia).mockImplementation(actual.recoverUploadedMedia);
    vi.mocked(mediaApi.repairUploadedMediaTags).mockImplementation(actual.repairUploadedMediaTags);
    const stats = { puts: 0, statusReads: 0 };
    class Request {
      readonly upload = { onprogress: null };
      status = 200;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open(_method: string, _url: string): void {}
      setRequestHeader(_name: string, _value: string): void {}
      send(_body: unknown): void { stats.puts++; this.onload?.(); }
      abort(): void { this.onabort?.(); }
    }
    vi.stubGlobal('XMLHttpRequest', Request);
    const json = (data: unknown): Response => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const fetch = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/presigned-upload')) return json({ mediaId, uploadUrl: 'https://storage.invalid/owned-put', contentType: mode === 'missing-mime' ? null : 'image/png', maxBytes: mediaApi.PRESIGNED_UPLOAD_THRESHOLD_BYTES });
      if (path.endsWith('/finalize')) return new Response(JSON.stringify({ success: false, error: { code: 'SYNTHETIC', message: 'Interrupted.', details: null } }), { status: 503, headers: { 'Content-Type': 'application/json' } });
      if (path.endsWith('/upload-status')) {
        stats.statusReads++;
        return json({ mediaId, phase: stats.statusReads === 1 ? 'verification-unconfirmed' : 'verified-copy', canRecover: stats.statusReads !== 1 });
      }
      if (path.endsWith('/recover-upload')) return json(makeAsset(mediaId, 'menu.png'));
      throw new Error('Unexpected boundary request');
    });
    vi.stubGlobal('fetch', fetch);
    const file = makeFile('menu.png', 12);Object.defineProperty(file, 'size', { value: mediaApi.PRESIGNED_UPLOAD_THRESHOLD_BYTES });
    return { stats, fetch, file };
  }

  it('the actual Retry button and real caller recover one known upload without another sign or PUT', async () => {
    const boundary = await realBoundary('uncertain-finalize');const uploaded = vi.fn();
    const view = renderWithIntl(<UploadDropzone onUploaded={uploaded} />);await dropFiles(view.getByTestId, [boundary.file]);
    await waitFor(() => expect(boundary.stats.statusReads).toBe(1));await retryFailed(view);
    await waitFor(() => expect(uploaded).toHaveBeenCalledTimes(1));
    expect(boundary.stats.puts).toBe(1);
    expect(boundary.fetch.mock.calls.map(([input]) => new URL(String(input)).pathname)).toEqual([
      '/v1/media/presigned-upload', `/v1/media/${mediaId}/finalize`, `/v1/media/${mediaId}/upload-status`, `/v1/media/${mediaId}/upload-status`, `/v1/media/${mediaId}/recover-upload`,
    ]);
  });

  it('a missing signed MIME blocks real Retry without another sign or any PUT', async () => {
    const boundary = await realBoundary('missing-mime');const view = renderWithIntl(<UploadDropzone />);
    await dropFiles(view.getByTestId, [boundary.file]);await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1));await retryFailed(view);
    expect(boundary.stats.puts).toBe(0);expect(boundary.fetch).toHaveBeenCalledTimes(1);
    expect(uploadMediaMock).toHaveBeenCalledTimes(1);expect(mediaApi.recoverUploadedMedia).not.toHaveBeenCalled();
  });

  it('manual retry recovers the original media ID and sends the file only once', async () => {
    uploadMediaMock.mockRejectedValueOnce(uncertain());
    vi.mocked(mediaApi.recoverUploadedMedia).mockResolvedValue({ asset: makeAsset(mediaId, 'menu.png'), duplicate: false });
    const uploaded = vi.fn(); const view = renderWithIntl(<UploadDropzone onUploaded={uploaded} />);
    await dropFiles(view.getByTestId, [makeFile('menu.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1));
    await retryFailed(view);
    await waitFor(() => expect(uploaded).toHaveBeenCalledTimes(1));
    expect(uploadMediaMock).toHaveBeenCalledTimes(1);
    expect(mediaApi.recoverUploadedMedia).toHaveBeenCalledWith(mediaId, expect.objectContaining({ expectedAuthContext: { userId: 'owner-a', organizationId: 'workspace-a' } }));
  });

  it('repeated uncertain manual retries keep checking the same identity', async () => {
    uploadMediaMock.mockRejectedValueOnce(uncertain());
    vi.mocked(mediaApi.recoverUploadedMedia).mockRejectedValue(uncertain());
    const view = renderWithIntl(<UploadDropzone />);
    await dropFiles(view.getByTestId, [makeFile('menu.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1));
    await retryFailed(view); await waitFor(() => expect(mediaApi.recoverUploadedMedia).toHaveBeenCalledTimes(1));
    await retryFailed(view); await waitFor(() => expect(mediaApi.recoverUploadedMedia).toHaveBeenCalledTimes(2));
    expect(uploadMediaMock).toHaveBeenCalledTimes(1);
  });

  it('retries failed tags with the original tag intent and no new upload', async () => {
    uploadMediaMock.mockRejectedValueOnce(new ApiError(409, 'UPLOAD_METADATA_FAILED', 'Tags failed.', { mediaId }));
    vi.mocked(mediaApi.repairUploadedMediaTags).mockResolvedValue(makeAsset(mediaId, 'menu.png'));
    const view = renderWithIntl(<UploadDropzone defaultTags={['original']} />);
    await dropFiles(view.getByTestId, [makeFile('menu.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1));
    view.rerender(<NextIntlClientProvider locale="en" messages={enMessages}><UploadDropzone defaultTags={['replacement']} /></NextIntlClientProvider>);
    await retryFailed(view);
    await waitFor(() => expect(mediaApi.repairUploadedMediaTags).toHaveBeenCalledWith(mediaId, ['original'], expect.objectContaining({ expectedAuthContext: { userId: 'owner-a', organizationId: 'workspace-a' } })));
    expect(uploadMediaMock).toHaveBeenCalledTimes(1); expect(mediaApi.recoverUploadedMedia).not.toHaveBeenCalled();
  });

  it('a malformed known-ID error cannot turn manual retry into a new file upload', async () => {
    uploadMediaMock.mockRejectedValueOnce(new ApiError(409, 'UPLOAD_FINALIZATION_UNCONFIRMED', 'Invalid identity.', { mediaId: '../unknown' }));
    const view = renderWithIntl(<UploadDropzone />);
    await dropFiles(view.getByTestId, [makeFile('menu.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1)); await retryFailed(view);
    expect(uploadMediaMock).toHaveBeenCalledTimes(1); expect(mediaApi.recoverUploadedMedia).not.toHaveBeenCalled();
  });

  it('a workspace switch aborts active jobs, discards old queued files and suppresses old callbacks', async () => {
    const signals: AbortSignal[] = [];
    uploadMediaMock.mockImplementation((_file: File, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      signals.push(options.signal); options.signal.addEventListener('abort', () => reject(new ApiError(0, 'UPLOAD_ABORTED', 'Aborted.', null)));
    }));
    const uploaded = vi.fn(), error = vi.fn();const view = renderWithIntl(<UploadDropzone onUploaded={uploaded} onError={error} />);
    await dropFiles(view.getByTestId, ['a','b','c','d'].map(name => makeFile(name+'.png', 1024)));
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(3));
    await act(async () => switchAuth({ activeOrgId: 'workspace-b' }));
    expect(signals.every(signal => signal.aborted)).toBe(true);
    expect(uploadMediaMock).toHaveBeenCalledTimes(3); expect(uploaded).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
    expect(view.queryByTestId('media-upload-tray-summary')).toBeNull();
  });

  it('an A to B to A account/workspace round trip cannot revive a discarded completion', async () => {
    let finish: ((value: { asset: MediaAsset; duplicate: boolean }) => void) | undefined;
    uploadMediaMock.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const uploaded = vi.fn(); const view = renderWithIntl(<UploadDropzone onUploaded={uploaded} />);
    await dropFiles(view.getByTestId, [makeFile('private.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      switchAuth({ user: { id: 'owner-b' }, activeOrgId: 'workspace-b' });
      switchAuth({ user: { id: 'owner-a' }, activeOrgId: 'workspace-a' });
      finish?.({ asset: makeAsset(mediaId, 'private.png'), duplicate: false });
    });
    expect(uploaded).not.toHaveBeenCalled(); expect(view.queryByTestId('media-upload-tray-summary')).toBeNull();
  });

  it('unmount aborts transport and ignores a late successful result', async () => {
    let finish: ((value: { asset: MediaAsset; duplicate: boolean }) => void) | undefined;
    let signal: AbortSignal | undefined;
    uploadMediaMock.mockImplementation((_file: File, options: { signal: AbortSignal }) => new Promise(resolve => { signal = options.signal; finish = resolve; }));
    const uploaded = vi.fn(); const view = renderWithIntl(<UploadDropzone onUploaded={uploaded} />);
    await dropFiles(view.getByTestId, [makeFile('private.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1)); view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => finish?.({ asset: makeAsset(mediaId, 'private.png'), duplicate: false }));
    expect(uploaded).not.toHaveBeenCalled();
  });

  it('an account switch cancels delayed filename toasts', async () => {
    uploadMediaMock.mockRejectedValueOnce(new ApiError(500, 'SYNTHETIC', 'Synthetic failure.', null));
    const view = renderWithIntl(<UploadDropzone />); await dropFiles(view.getByTestId, [makeFile('private-name.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1));
    await act(async () => { switchAuth({ user: { id: 'owner-b' } }); await new Promise(resolve => setTimeout(resolve, 450)); });
    expect(notifyErrorMock).not.toHaveBeenCalled();
  });

  it('a raw429 during known-ID tag repair remains a failed metadata action', async () => {
    uploadMediaMock.mockRejectedValueOnce(new ApiError(409, 'UPLOAD_METADATA_FAILED', 'Tags failed.', { mediaId }));
    vi.mocked(mediaApi.repairUploadedMediaTags).mockRejectedValueOnce(new ApiError(429, 'RATE', 'Slow down.', null));
    const view = renderWithIntl(<UploadDropzone defaultTags={['menu']} />);
    await dropFiles(view.getByTestId, [makeFile('menu.png', 1024)]);
    await waitFor(() => expect(uploadMediaMock).toHaveBeenCalledTimes(1)); await retryFailed(view);
    await waitFor(() => expect(mediaApi.repairUploadedMediaTags).toHaveBeenCalledTimes(1));
    expect(uploadMediaMock).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('media-upload-progress')?.getAttribute('data-upload-status') ?? 'error').toBe('error');
  });

  it.each([true, false])('new workspace work uses its committed callbacks (success=%s)', async success => {
    const oldUploaded=vi.fn(),oldError=vi.fn(),nextUploaded=vi.fn(),nextError=vi.fn();
    const view=renderWithIntl(<UploadDropzone onUploaded={oldUploaded} onError={oldError} />);
    await act(async()=>switchAuth({ user:{id:'owner-b'}, activeOrgId:'workspace-b' }));
    view.rerender(<NextIntlClientProvider locale="en" messages={enMessages}><UploadDropzone onUploaded={nextUploaded} onError={nextError} /></NextIntlClientProvider>);
    if(success)uploadMediaMock.mockResolvedValueOnce({asset:makeAsset(mediaId,'new.png'),duplicate:false});
    else uploadMediaMock.mockRejectedValueOnce(new ApiError(500,'SYNTHETIC','Failure.',null));
    await dropFiles(view.getByTestId,[makeFile('new.png',1024)]);
    await waitFor(()=>expect(success?nextUploaded:nextError).toHaveBeenCalledTimes(1));
    expect(oldUploaded).not.toHaveBeenCalled();expect(oldError).not.toHaveBeenCalled();
    expect(uploadMediaMock).toHaveBeenCalledWith(expect.objectContaining({name:'new.png'}),expect.objectContaining({expectedAuthContext:{userId:'owner-b',organizationId:'workspace-b'}}));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('UploadDropzone — cancel', () => {
  it('aborts the in-flight upload: the AbortController passed to uploadMedia is actually signalled, and the row settles as cancelled (not failed)', async () => {
    let capturedSignal: AbortSignal | undefined;
    uploadMediaMock.mockImplementation(
      (_file: File, options: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          capturedSignal = options.signal;
          options.signal?.addEventListener('abort', () => {
            reject(new ApiError(0, 'UPLOAD_ABORTED', 'Upload was aborted.', null));
          });
          // Never resolves on its own — this job only ever settles via the
          // Cancel button's abort(), proving the click is what drives it.
        }),
    );

    const { getByTestId } = renderWithIntl(<UploadDropzone />);
    await dropFiles(getByTestId, [makeFile('holiday.png', 2048)]);

    await waitFor(() => {
      expect(getByTestId('media-upload-progress').getAttribute('data-upload-status')).toBe('uploading');
    });

    // The transport was handed a REAL AbortController signal, unsignalled so far.
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);

    await act(async () => {
      fireEvent.click(getByTestId('media-upload-cancel'));
    });

    // Cancel flips the same signal `uploadMedia` was given — synchronously,
    // proving the AbortController is real and wired end-to-end, not a no-op.
    expect(capturedSignal?.aborted).toBe(true);

    // With nothing else in flight, a settled job auto-collapses the tray to
    // its one-line summary (same as a success/failure would) — the summary
    // must still SAY "cancelled" rather than silently reading "0 done · 0
    // failed · 0 uploading", which would look like nothing happened.
    await waitFor(() => {
      expect(getByTestId('media-upload-tray-summary').textContent).toContain('1 cancelled');
    });

    // Expanding the tray again confirms the row itself settled as
    // 'cancelled' (not 'error') and never fired a failure toast.
    await act(async () => {
      fireEvent.click(getByTestId('media-upload-tray-toggle'));
    });
    expect(getByTestId('media-upload-progress').getAttribute('data-upload-status')).toBe('cancelled');
    expect(notifyErrorMock).not.toHaveBeenCalled();
  });

  it('cancelling a still-queued job (nothing in flight yet) settles it as cancelled without ever calling uploadMedia for it', async () => {
    // MAX_CONCURRENT is 3, so drop 4 files and block every dispatched upload
    // forever — the first 3 occupy every slot as 'uploading', leaving the
    // 4th stuck 'queued' for the whole test.
    uploadMediaMock.mockImplementation(() => new Promise(() => {}));

    const { getByTestId, getAllByTestId } = renderWithIntl(<UploadDropzone />);
    await dropFiles(getByTestId, [
      makeFile('a.png', 1024),
      makeFile('b.png', 1024),
      makeFile('c.png', 1024),
      makeFile('d.png', 1024),
    ]);

    await waitFor(() => {
      expect(uploadMediaMock).toHaveBeenCalledTimes(3);
      const rows = getAllByTestId('media-upload-progress');
      expect(rows.some((r) => r.getAttribute('data-upload-status') === 'queued')).toBe(true);
    });

    const rows = getAllByTestId('media-upload-progress');
    const queuedRow = rows.find((r) => r.getAttribute('data-upload-status') === 'queued')!;
    const cancelBtn = queuedRow.querySelector('[data-testid="media-upload-cancel"]') as HTMLElement;

    await act(async () => {
      fireEvent.click(cancelBtn);
    });

    await waitFor(() => {
      expect(queuedRow.getAttribute('data-upload-status')).toBe('cancelled');
    });
    // The cancelled file never reached the transport — still exactly the 3
    // dispatches from the other files, none for this one.
    expect(uploadMediaMock).toHaveBeenCalledTimes(3);
  });
});

describe('UploadDropzone — retry', () => {
  it('retries exactly the failed file: one extra uploadMedia call, for the same file, after a real (non-429) failure', async () => {
    let calls = 0;
    const capturedFiles: File[] = [];
    uploadMediaMock.mockImplementation((file: File) => {
      calls += 1;
      capturedFiles.push(file);
      if (calls === 1) {
        return Promise.reject(new ApiError(500, 'INTERNAL', 'Server exploded.', null));
      }
      return Promise.resolve({ asset: makeAsset('asset-1', file.name), duplicate: false });
    });

    const { getByTestId } = renderWithIntl(<UploadDropzone />);
    const file = makeFile('report.png', 4096);
    await dropFiles(getByTestId, [file]);

    await waitFor(() => {
      expect(getByTestId('media-upload-progress').getAttribute('data-upload-status')).toBe('error');
    });
    expect(uploadMediaMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(getByTestId('media-upload-retry'));
    });

    // Once the retry succeeds, nothing is failed or active any more, so the
    // tray auto-collapses to its one-line summary (same settle-and-collapse
    // behavior as any other cleared batch) — read the outcome off the
    // summary rather than the now-hidden row.
    await waitFor(() => {
      expect(getByTestId('media-upload-tray-summary').textContent).toContain('1 done');
    });

    // Exactly one more attempt, and it was the SAME file that failed.
    expect(uploadMediaMock).toHaveBeenCalledTimes(2);
    expect(capturedFiles[0]).toBe(file);
    expect(capturedFiles[1]).toBe(file);
  });
});

describe('UploadDropzone — quota precheck', () => {
  const tightUsage: StorageUsage = {
    usedBytes: 990_000,
    limitBytes: 1_000_000,
    percentUsed: 99,
  };

  it('blocks an oversized batch fail-first: uploadMedia is never called and one clear error toast fires', async () => {
    const { getByTestId } = renderWithIntl(<UploadDropzone usage={tightUsage} />);
    // 50,000 bytes requested against only ~10,000 bytes remaining.
    await dropFiles(getByTestId, [makeFile('too-big.png', 50_000)]);

    expect(uploadMediaMock).not.toHaveBeenCalled();
    expect(notifyErrorMock).toHaveBeenCalledTimes(1);
    // No job row was ever added to the tray for the rejected batch.
    expect(() => getByTestId('media-upload-progress')).toThrow();
  });

  it('allows a batch that fits under the remaining quota', async () => {
    uploadMediaMock.mockImplementation(() => new Promise(() => {}));
    const { getByTestId } = renderWithIntl(<UploadDropzone usage={tightUsage} />);
    await dropFiles(getByTestId, [makeFile('small.png', 5_000)]);

    await waitFor(() => {
      expect(uploadMediaMock).toHaveBeenCalledTimes(1);
    });
    expect(notifyErrorMock).not.toHaveBeenCalled();
  });

  it('skips the precheck entirely when no usage snapshot is supplied (server remains the source of truth)', async () => {
    uploadMediaMock.mockImplementation(() => new Promise(() => {}));
    const { getByTestId } = renderWithIntl(<UploadDropzone />);
    await dropFiles(getByTestId, [makeFile('huge.png', 50_000)]);

    await waitFor(() => {
      expect(uploadMediaMock).toHaveBeenCalledTimes(1);
    });
  });
});
