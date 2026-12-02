import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../env', () => ({ env: { apiBaseUrl: 'https://api.invalid/v1' } }));
const fixture = vi.hoisted(() => ({
  state: {
    user: { id: 'owner-a' }, activeOrgId: 'workspace-a', activeSiteId: null,
    accessToken: 'synthetic-a', refreshToken: null as string | null, accessTokenExpiresAt: null,
    setSession: vi.fn(), clear: vi.fn(),
  },
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => fixture.state } }));

import { ApiError } from '../api-client';
import { finalizeMediaUpload, recoverUploadedMedia, repairUploadedMediaTags, PRESIGNED_UPLOAD_THRESHOLD_BYTES, uploadMedia } from '../media-api';

class UploadRequest {
  static sent: UploadRequest[] = [];
  static onSend: (request: UploadRequest) => void = request => request.onload?.();
  readonly headers: Record<string, string> = {};
  readonly upload = { onprogress: null as ((event: ProgressEvent) => void) | null };
  status = 200;
  responseText = JSON.stringify({ success: true, data: { id: mediaId, status: 'processing' } });
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  url = '';
  method = '';
  aborted = false;
  open(method: string, url: string): void { this.method = method; this.url = url; }
  getResponseHeader(_name: string): string | null { return null; }
  setRequestHeader(name: string, value: string): void { this.headers[name] = value; }
  send(_body: unknown): void { UploadRequest.sent.push(this); UploadRequest.onSend(this); }
  abort(): void { this.aborted = true; this.onabort?.(); }
}

const mediaId = '6ee9b4ee-148c-49cb-b85c-c70950428918';
const basePath = `/v1/media/${mediaId}`;
const asset = { id: mediaId, status: 'processing' };
const verified = { mediaId, phase: 'verified-copy', canRecover: true };
const presign = {
  uploadUrl: 'https://storage.invalid/owned-put', contentType: 'audio/mpeg', mediaId,
  objectKey: 'raw/workspace-a/source', expiresAt: '2026-11-02T00:00:00Z',
  maxBytes: PRESIGNED_UPLOAD_THRESHOLD_BYTES,
};
const json = (data: unknown): Response => new Response(JSON.stringify({ success: true, data }), {
  status: 200, headers: { 'Content-Type': 'application/json' },
});
const failure = (status: number): Response => new Response(JSON.stringify({
  success: false, error: { code: 'SYNTHETIC_FAILURE', message: 'Synthetic failure', details: null },
}), { status, headers: { 'Content-Type': 'application/json' } });

type Reply = () => Response | Promise<Response>;
function serve(overrides: { finalize?: Reply; status?: Reply; recover?: Reply; tag?: Reply; sign?: Reply } = {}) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/media/presigned-upload') return overrides.sign ? overrides.sign() : json(presign);
    if (path === `${basePath}/finalize`) return overrides.finalize ? overrides.finalize() : json(asset);
    if (path === `${basePath}/upload-status`) return overrides.status ? overrides.status() : json(verified);
    if (path === `${basePath}/recover-upload`) return overrides.recover ? overrides.recover() : json(asset);
    if (path === basePath && init?.method === 'PATCH') return overrides.tag ? overrides.tag() : json(asset);
    throw new Error('Unexpected synthetic request');
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
const paths = (fetch: ReturnType<typeof serve>): string[] => fetch.mock.calls.map(([input]) => new URL(String(input)).pathname);
function largeFile(): File {
  const file = new File(['synthetic'], 'menu.mp3', { type: 'audio/mpeg' });
  // Exercise caller routing without allocating200MiB; HTTP/XHR are boundaries
  // here. These tests make no real-provider byte-size/browser-runtime claim.
  Object.defineProperty(file, 'size', { value: PRESIGNED_UPLOAD_THRESHOLD_BYTES });
  return file;
}
beforeEach(() => {
  fixture.state.user = { id: 'owner-a' }; fixture.state.activeOrgId = 'workspace-a';
  fixture.state.accessToken = 'synthetic-a';
  fixture.state.refreshToken = null; fixture.state.setSession.mockReset(); fixture.state.clear.mockReset();
  UploadRequest.sent = []; UploadRequest.onSend = request => request.onload?.();
  vi.stubGlobal('XMLHttpRequest', UploadRequest);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('direct upload caller with the real API client', () => {
  it('recovers one confirmed copy after503 without another PUT or finalize, retaining starting authority', async () => {
    const fetch = serve({ finalize: () => failure(503) });
    await expect(uploadMedia(largeFile())).resolves.toEqual({ asset, duplicate: false });
    expect(paths(fetch)).toEqual(['/v1/media/presigned-upload', `${basePath}/finalize`, `${basePath}/upload-status`, `${basePath}/recover-upload`]);
    expect(UploadRequest.sent).toHaveLength(1);
    expect(UploadRequest.sent[0]?.headers).toEqual({ 'Content-Type': 'audio/mpeg' });
    for (const [, init] of fetch.mock.calls) expect(init?.headers).toMatchObject({ Authorization: 'Bearer synthetic-a', 'X-Org-Id': 'workspace-a' });
  });

  it.each(['processing', 'ready', 'failed'])('reads back a protected completed %s entry after a lost reply', async phase => {
    const fetch = serve({ finalize: () => { throw new TypeError('synthetic reply lost'); }, status: () => json({ mediaId, phase, canRecover: false }) });
    await expect(uploadMedia(largeFile())).resolves.toMatchObject({ asset });
    expect(paths(fetch).filter(path => path.endsWith('/recover-upload'))).toHaveLength(1);
    expect(UploadRequest.sent).toHaveLength(1);
  });

  it.each(['pending-upload', 'verification-unconfirmed', 'legacy-content'])('does not promote %s from metadata', async phase => {
    const fetch = serve({ finalize: () => failure(500), status: () => json({ mediaId, phase, canRecover: false }) });
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ status: 409, code: 'UPLOAD_FINALIZATION_UNCONFIRMED', details: { mediaId } });
    expect(paths(fetch)).not.toContain(`${basePath}/recover-upload`);
    expect(UploadRequest.sent).toHaveLength(1);
  });

  it.each([{ ...verified, mediaId: 'other-id' }, { ...verified, canRecover: false }, { mediaId, phase: 'ready', canRecover: true }])('refuses a mismatched or inconsistent status %j', async status => {
    const fetch = serve({ finalize: () => failure(503), status: () => json(status) });
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ code: 'UPLOAD_FINALIZATION_UNCONFIRMED' });
    expect(paths(fetch)).not.toContain(`${basePath}/recover-upload`);
  });

  it.each([400, 403, 404, 409])('retains definitive finalize%s without a status/recovery attempt', async status => {
    const fetch = serve({ finalize: () => failure(status) });
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ status, code: 'UPLOAD_FINALIZATION_FAILED', details: { mediaId } });
    expect(paths(fetch)).toHaveLength(2);
  });

  it.each(['finalize', 'status', 'recover'] as const)('a late429 at %s cannot trigger the tray whole-file429 retry', async phase => {
    const fetch = serve({ finalize: () => failure(phase === 'finalize' ? 429 : 503),
      ...(phase === 'status' ? { status: () => failure(429) } : {}),
      ...(phase === 'recover' ? { recover: () => failure(429) } : {}) });
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ status: 409, code: 'UPLOAD_FINALIZATION_UNCONFIRMED' });
    expect(UploadRequest.sent).toHaveLength(1);
    expect(paths(fetch).filter(path => path.endsWith('/finalize'))).toHaveLength(1);
  });

  it('does not retry recovery when its response is lost', async () => {
    const fetch = serve({ finalize: () => failure(503), recover: () => { throw new TypeError('synthetic lost recovery reply'); } });
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ status: 409, code: 'UPLOAD_FINALIZATION_UNCONFIRMED' });
    expect(paths(fetch).filter(path => path.endsWith('/recover-upload'))).toHaveLength(1);
    expect(UploadRequest.sent).toHaveLength(1);
  });

  it('retains an unknown outcome when the status service is unavailable', async () => {
    const fetch = serve({ finalize: () => failure(503), status: () => failure(503) });
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ code: 'UPLOAD_FINALIZATION_UNCONFIRMED' });
    expect(paths(fetch)).toHaveLength(3);
  });

  it('reconciles a truncated successful finalize JSON reply', async () => {
    const fetch = serve({ finalize: () => new Response('{', { status: 201, headers: { 'Content-Type': 'application/json' } }) });
    await expect(uploadMedia(largeFile())).resolves.toMatchObject({ asset });
    expect(paths(fetch)).toHaveLength(4);
  });

  it('reconciles a non-JSON successful finalize reply', async () => {
    serve({ finalize: () => new Response('incomplete gateway reply', { status: 200 }) });
    await expect(uploadMedia(largeFile())).resolves.toMatchObject({ asset });
    expect(UploadRequest.sent).toHaveLength(1);
  });

  it('rejects a wrong recovery result without reporting another media item as success', async () => {
    serve({ finalize: () => failure(503), recover: () => json({ ...asset, id: 'other-id' }) });
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ code: 'UPLOAD_FINALIZATION_UNCONFIRMED' });
  });

  it('an already-aborted upload sends no API call or bytes', async () => {
    const fetch = serve(); const controller = new AbortController(); controller.abort();
    await expect(uploadMedia(largeFile(), { signal: controller.signal })).rejects.toMatchObject({ code: 'UPLOAD_ABORTED' });
    expect(fetch).not.toHaveBeenCalled(); expect(UploadRequest.sent).toHaveLength(0);
  });

  it('cancellation after signing sends no bytes', async () => {
    const controller = new AbortController();
    const fetch = serve({ sign: () => { controller.abort(); return json(presign); } });
    await expect(uploadMedia(largeFile(), { signal: controller.signal })).rejects.toMatchObject({ code: 'UPLOAD_ABORTED' });
    expect(paths(fetch)).toHaveLength(1); expect(UploadRequest.sent).toHaveLength(0);
  });

  it('an account switch during signing prevents storage PUT', async () => {
    serve({ sign: () => { fixture.state.user = { id: 'owner-b' }; return json(presign); } });
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(UploadRequest.sent).toHaveLength(0);
  });

  it('a workspace switch during PUT stops finalization and stale progress', async () => {
    const fetch = serve(); const progress = vi.fn();
    UploadRequest.onSend = request => {
      fixture.state.activeOrgId = 'workspace-b';
      request.upload.onprogress?.(new ProgressEvent('progress', { lengthComputable: true, loaded: 1, total: 1 }));
      request.onload?.();
    };
    await expect(uploadMedia(largeFile(), { onProgress: progress })).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(progress).not.toHaveBeenCalled(); expect(paths(fetch)).toHaveLength(1);
    expect(UploadRequest.sent[0]?.aborted).toBe(true);
  });

  it('a context switch during status read prevents recovery', async () => {
    const fetch = serve({ finalize: () => failure(503), status: () => { fixture.state.activeOrgId = 'workspace-b'; return json(verified); } });
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(paths(fetch)).not.toContain(`${basePath}/recover-upload`);
  });

  it('a late recovery for another active account cannot tag or report success', async () => {
    const fetch = serve({ finalize: () => failure(503), recover: () => { fixture.state.user = { id: 'owner-b' }; return json(asset); } });
    await expect(uploadMedia(largeFile(), { tags: ['menu'] })).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(paths(fetch)).not.toContain(basePath);
  });

  it('cancellation during finalize prevents status/recovery', async () => {
    const controller = new AbortController();
    const fetch = serve({ finalize: () => { controller.abort(); throw new DOMException('Synthetic cancellation', 'AbortError'); } });
    await expect(uploadMedia(largeFile(), { signal: controller.signal })).rejects.toMatchObject({ code: 'UPLOAD_ABORTED' });
    expect(paths(fetch)).toHaveLength(2);
  });

  it('cancelling an in-flight PUT settles and removes all handlers', async () => {
    const controller = new AbortController(); const fetch = serve();
    UploadRequest.onSend = () => controller.abort();
    await expect(uploadMedia(largeFile(), { signal: controller.signal })).rejects.toMatchObject({ code: 'UPLOAD_ABORTED' });
    const request = UploadRequest.sent[0];
    expect(request?.aborted).toBe(true);
    expect(request?.onload).toBeNull(); expect(request?.upload.onprogress).toBeNull();
    expect(paths(fetch)).toHaveLength(1);
  });

  it('completion detaches the abort listener before later cancellation', async () => {
    const controller = new AbortController(); serve();
    await uploadMedia(largeFile(), { signal: controller.signal }); controller.abort();
    expect(UploadRequest.sent[0]?.aborted).toBe(false);
  });

  it.each([429, 503])('tagging failure%s preserves uploaded identity and cannot requeue the file', async status => {
    const fetch = serve({ tag: () => failure(status) });
    await expect(uploadMedia(largeFile(), { tags: ['menu'] })).rejects.toMatchObject({ status: 409, code: 'UPLOAD_METADATA_FAILED', details: { mediaId } });
    expect(paths(fetch).filter(path => path.endsWith('/finalize'))).toHaveLength(1);
    expect(UploadRequest.sent).toHaveLength(1);
  });

  it('can reconcile a known ID without creating an upload or sending bytes', async () => {
    const fetch = serve({ finalize: () => failure(503) });
    await expect(finalizeMediaUpload(mediaId)).resolves.toEqual(asset);
    expect(paths(fetch)).toEqual([`${basePath}/finalize`, `${basePath}/upload-status`, `${basePath}/recover-upload`]);
    expect(UploadRequest.sent).toHaveLength(0);
  });

  it('keeps definitive recovery authority and missing-entry refusals', async () => {
    const fetch = serve({ finalize: () => failure(503), recover: () => failure(404) });
    await expect(uploadMedia(largeFile())).rejects.toBeInstanceOf(ApiError);
    expect(paths(fetch)).toHaveLength(4);
    expect(UploadRequest.sent).toHaveLength(1);
  });
});

describe('manual known-ID continuation and multipart authority', () => {
  it.each([
    { ...presign, mediaId: undefined }, { ...presign, uploadUrl: 'javascript:void(0)' },
    { ...presign, uploadUrl: 'https://user:secret@storage.invalid/upload' }, { ...presign, maxBytes: 1 },
    { ...presign, contentType: 'image/png\r\nX-Forged: value' },
  ])('refuses malformed prepared authority before PUT %j', async prepared => {
    const fetch=serve({sign:()=>json(prepared)});
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({code:'INVALID_UPLOAD_CONTRACT'});
    expect(paths(fetch)).toEqual(['/v1/media/presigned-upload']);expect(UploadRequest.sent).toHaveLength(0);
  });
  it('a pending known upload finalizes once without requesting another URL or sending bytes', async () => {
    const fetch = serve({ status: () => json({ mediaId, phase: 'pending-upload', canRecover: false }) });
    await expect(recoverUploadedMedia(mediaId)).resolves.toMatchObject({ asset });
    expect(paths(fetch)).toEqual([`${basePath}/upload-status`, `${basePath}/finalize`]);
    expect(UploadRequest.sent).toHaveLength(0);
  });

  it('a verified known upload uses only status and recovery', async () => {
    const fetch = serve(); await expect(recoverUploadedMedia(mediaId)).resolves.toMatchObject({ asset });
    expect(paths(fetch)).toEqual([`${basePath}/upload-status`, `${basePath}/recover-upload`]);
    expect(UploadRequest.sent).toHaveLength(0);
  });

  it('a pending finalize interruption stays bounded when status is still pending', async () => {
    const fetch = serve({ finalize: () => failure(503), status: () => json({ mediaId, phase: 'pending-upload', canRecover: false }) });
    await expect(recoverUploadedMedia(mediaId)).rejects.toMatchObject({ code: 'UPLOAD_FINALIZATION_UNCONFIRMED', details: { mediaId } });
    expect(paths(fetch)).toEqual([`${basePath}/upload-status`, `${basePath}/finalize`, `${basePath}/upload-status`]);
    expect(UploadRequest.sent).toHaveLength(0);
  });

  it('an unconfirmed copy stays held on manual retry without calling finalize or writing bytes', async () => {
    const fetch = serve({ status: () => json({ mediaId, phase: 'verification-unconfirmed', canRecover: false }) });
    await expect(recoverUploadedMedia(mediaId)).rejects.toMatchObject({ code: 'UPLOAD_FINALIZATION_UNCONFIRMED' });
    expect(paths(fetch)).toEqual([`${basePath}/upload-status`]); expect(UploadRequest.sent).toHaveLength(0);
  });

  it('lost direct PUT response retains its ID, and manual recovery never repeats PUT', async () => {
    const fetch = serve({ status: () => json({ mediaId, phase: 'pending-upload', canRecover: false }) });
    UploadRequest.onSend = request => request.onerror?.();
    await expect(uploadMedia(largeFile())).rejects.toMatchObject({ code: 'UPLOAD_TRANSPORT_UNCONFIRMED', details: { mediaId } });
    await expect(recoverUploadedMedia(mediaId)).resolves.toMatchObject({ asset });
    expect(UploadRequest.sent).toHaveLength(1);
    expect(paths(fetch)).toEqual(['/v1/media/presigned-upload', `${basePath}/upload-status`, `${basePath}/finalize`]);
  });

  it('tag repair only PATCHes the known ID and checks its identity', async () => {
    const fetch = serve(); await expect(repairUploadedMediaTags(mediaId, ['menu'])).resolves.toEqual(asset);
    expect(paths(fetch)).toEqual([basePath]); expect(UploadRequest.sent).toHaveLength(0);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ tags: ['menu'] }) });
  });

  it('tag repair refuses a different returned media identity', async () => {
    serve({ tag: () => json({ ...asset, id: 'other-id' }) });
    await expect(repairUploadedMediaTags(mediaId, ['menu'])).rejects.toMatchObject({ code: 'UPLOAD_METADATA_FAILED', details: { mediaId } });
  });

  it.each([false,true])('captured stale authority stops upload before I/O (large=%s)', async large => {
    const fetch = serve(); fixture.state.activeOrgId = 'workspace-b';
    await expect(uploadMedia(large ? largeFile() : new File(['small'], 'small.png', { type: 'image/png' }), {
      expectedAuthContext: { userId: 'owner-a', organizationId: 'workspace-a' },
    })).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(fetch).not.toHaveBeenCalled(); expect(UploadRequest.sent).toHaveLength(0);
  });

  it('multipart completion for a replacement account cannot report success', async () => {
    const fetch = serve(); UploadRequest.onSend = request => { fixture.state.user = { id: 'owner-b' }; request.onload?.(); };
    await expect(uploadMedia(new File(['small'], 'small.png', { type: 'image/png' }))).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(UploadRequest.sent).toHaveLength(1); expect(fetch).not.toHaveBeenCalled();
    expect(UploadRequest.sent[0]?.headers).toEqual({ Authorization: 'Bearer synthetic-a', 'X-Org-Id': 'workspace-a' });
  });

  it('multipart401 refresh cannot replay the file into a replacement workspace', async () => {
    fixture.state.refreshToken = 'synthetic-refresh';
    UploadRequest.onSend = request => { request.status = 401; request.responseText = JSON.stringify({ success: false, error: { code: 'EXPIRED', message: 'Expired.', details: null } }); request.onload?.(); };
    const fetch = vi.fn(async () => { fixture.state.activeOrgId = 'workspace-b'; return json({ accessToken: 'synthetic-new', user: { id: 'owner-a' } }); });vi.stubGlobal('fetch',fetch);
    await expect(uploadMedia(new File(['small'], 'small.png', { type: 'image/png' }))).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(fetch).toHaveBeenCalledTimes(1); expect(UploadRequest.sent).toHaveLength(1);
  });

  it('multipart completion detaches its abort listener', async () => {
    serve(); const controller = new AbortController();
    await uploadMedia(new File(['small'], 'small.png', { type: 'image/png' }), { signal: controller.signal });controller.abort();
    expect(UploadRequest.sent[0]?.aborted).toBe(false);
    expect(UploadRequest.sent[0]?.onload).toBeNull(); expect(UploadRequest.sent[0]?.upload.onprogress).toBeNull();
  });
});
