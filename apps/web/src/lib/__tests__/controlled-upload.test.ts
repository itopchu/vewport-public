import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEDIA_UPLOAD_PART_BYTES, type MediaUploadGrantSnapshot } from '@vewport/shared-types';

const auth = vi.hoisted(() => ({ state: { user: { id: 'owner-a' }, activeOrgId: 'org-a', activeSiteId: null,
  accessToken: 'synthetic', refreshToken: null, accessTokenExpiresAt: null } }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => auth.state } }));
vi.mock('../env', () => ({ env: { apiBaseUrl: 'https://api.invalid/v1', controlledUploadsEnabled: true } }));
import { uploadControlledMedia, controlledIntentFromError, type ControlledUploadIntent } from '../controlled-upload';
import { uploadMedia } from '../media-api';

const id = 'b60edc39-a1a4-41b8-a359-7fe03d6b3653';
const nonce = 'e36550d4-ccdc-417e-aef4-ed81595135e1';
const context = { userId: 'owner-a', organizationId: 'org-a' };
const prefix = '/v1/media/upload-grants';
const json = (data: unknown): Response => new Response(JSON.stringify({ success: true, data }), { headers: { 'Content-Type': 'application/json' } });
type Phase = NonNullable<MediaUploadGrantSnapshot['progress']>['phase'];

function setup(size = 2 * MEDIA_UPLOAD_PART_BYTES + 7, mimeType = 'image/png') {
  const file = new File([new Uint8Array(size)], mimeType === 'video/mp4' ? 'clip.mp4' : 'menu.png', { type: mimeType });
  let phase: Phase = 'reserved', offset = 0, writeId: string | null = null, finishId: string | null = null;
  const snapshot = (): MediaUploadGrantSnapshot => ({ id, clientNonce: nonce, protocol: 'vewport-upload/1', generation: 1,
    state: 'prepared', filename: file.name, mimeType: file.type, expectedBytes: size, reservedBytes: size,
    canUpload: phase !== 'adopted', createdAt: '', expiresAt: '', closedAt: null,
    progress: { phase, acceptedBytes: offset, writeOperationId: writeId, finishOperationId: finishId } });
  let hook: ((path: string, init?: RequestInit) => Response | void | Promise<Response | void>) | undefined;
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input)).pathname;
    const special = await hook?.(path, init);
    if (special) return special;
    if (path === `${prefix}/capabilities`) return json({ enabled: true, protocol: 'vewport-upload/1', partBytes: MEDIA_UPLOAD_PART_BYTES,
      maxFileBytes: 50 * 1024 * 1024, mimeTypes: ['image/png'] });
    if (path === prefix || path === `${prefix}/${id}` || path === `${prefix}/by-nonce/${nonce}`) return json(snapshot());
    if (path.endsWith('/start')) { phase = 'ready-for-chunks'; return json(snapshot()); }
    if (init?.method === 'PATCH') {
      const parts = path.split('/'); writeId = parts.at(-2)!;
      offset = Number(parts.at(-1)) + (init.body as Blob).size;
      phase = offset === size ? 'bytes-acknowledged' : 'ready-for-chunks'; return json(snapshot());
    }
    if (path.endsWith('/complete')) { finishId = (JSON.parse(String(init?.body)) as { operationId: string }).operationId; phase = 'verified'; return json(snapshot()); }
    if (path.endsWith('/adopt')) { phase = 'adopted'; return json(snapshot()); }
    if (path.endsWith('/cancel')) { phase = 'cancelled'; return json(snapshot()); }
    if (path === `/v1/media/${id}`) return json({ id, status: 'processing' });
    throw new Error('Unexpected synthetic request');
  });
  vi.stubGlobal('fetch', fetch);
  return { file, fetch, snapshot, setPhase: (value: Phase) => { phase = value; }, setOffset: (value: number) => { offset = value; },
    setWrite: (value: string) => { writeId = value; }, setHook: (value: typeof hook) => { hook = value; } };
}
const options = () => ({ expectedAuthContext: context, controlledIntent: { clientNonce: nonce } });
const paths = (fetch: ReturnType<typeof setup>['fetch']) => fetch.mock.calls.map(([input]) => new URL(String(input)).pathname);
beforeEach(() => { auth.state.activeOrgId = 'org-a'; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('controlled upload intent and acknowledgement', () => {
  it('uses the same intent and byte protocol for an advertised MP4', async () => {
    const f = setup(123, 'video/mp4');
    f.setHook(path => path.endsWith('/capabilities') ? json({ enabled: true, protocol: 'vewport-upload/1',
      partBytes: MEDIA_UPLOAD_PART_BYTES, maxFileBytes: 50 * 1024 * 1024, mimeTypes: ['image/png', 'video/mp4'] }) : undefined);
    expect((await uploadControlledMedia(f.file, options())).asset.id).toBe(id);
    expect(paths(f.fetch).filter(path => path === prefix)).toHaveLength(1);
    expect(f.fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  });
  it('refuses an unadvertised MP4 before allocating an intent or falling back', async () => {
    const f = setup(123, 'video/mp4');
    await expect(uploadControlledMedia(f.file, options())).rejects.toMatchObject({ code: 'CONTROLLED_UPLOAD_UNAVAILABLE' });
    expect(paths(f.fetch)).toEqual([`${prefix}/capabilities`]);
  });
  it('uploads fixed parts once, reports server acknowledgements, and returns the adopted entry', async () => {
    const f = setup(), progress: number[] = [], saved: ControlledUploadIntent[] = [];
    expect((await uploadControlledMedia(f.file, { ...options(), onProgress: p => progress.push(p.loaded), onControlledIntent: intent => saved.push(intent) })).asset.id).toBe(id);
    expect(progress).toEqual([0, MEDIA_UPLOAD_PART_BYTES, 2 * MEDIA_UPLOAD_PART_BYTES, f.file.size]);
    const chunks = f.fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH');
    expect(chunks.map(([, init]) => (init!.body as Blob).size)).toEqual([MEDIA_UPLOAD_PART_BYTES, MEDIA_UPLOAD_PART_BYTES, 7]);
    expect(chunks.every(([, init]) => (init!.headers as Record<string, string>)['X-Org-Id'] === 'org-a')).toBe(true);
    expect(saved.every(intent => intent.clientNonce === nonce)).toBe(true);
    expect(paths(f.fetch).filter(path => path === prefix)).toHaveLength(1);
  });

  it('reconciles a lost chunk response without resending its bytes', async () => {
    const f = setup(123);
    f.setHook((path, init) => {
      if (init?.method !== 'PATCH') return;
      f.setWrite(path.split('/').at(-2)!); f.setOffset(123); f.setPhase('bytes-acknowledged');
      throw new TypeError('Synthetic lost acknowledgement');
    });
    expect((await uploadControlledMedia(f.file, options())).asset.id).toBe(id);
    expect(f.fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  });

  it('retains an unresolved writer and manual retry reads it without sending more bytes', async () => {
    const f = setup(123);
    f.setHook((path, init) => {
      if (init?.method !== 'PATCH') return;
      f.setWrite(path.split('/').at(-2)!); f.setPhase('write-unconfirmed'); throw new TypeError('Synthetic disconnect');
    });
    const error: unknown = await uploadControlledMedia(f.file, options()).catch((value: unknown) => value);
    const intent = controlledIntentFromError(error);
    expect(intent?.write?.offset).toBe(0);
    expect(intent?.grantId).toBe(id);
    await expect(uploadControlledMedia(f.file, { ...options(), controlledIntent: intent })).rejects.toMatchObject({ code: 'CONTROLLED_UPLOAD_UNCONFIRMED' });
    expect(f.fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
    expect(paths(f.fetch).filter(path => path === prefix)).toHaveLength(1);
  });

  it('never repeats a chunk on 401 or selects a legacy upload route', async () => {
    const f = setup(123);
    f.setHook((_path, init) => init?.method === 'PATCH' ? new Response(JSON.stringify({ success: false,
      error: { code: 'UNAUTHENTICATED', message: 'Synthetic expired session', details: null } }), { status: 401, headers: { 'Content-Type': 'application/json' } }) : undefined);
    await expect(uploadControlledMedia(f.file, options())).rejects.toMatchObject({ status: 409 });
    expect(f.fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
    expect(paths(f.fetch).some(path => path.includes('presigned-upload') || path.endsWith('/media/upload') || path.includes('/auth/refresh'))).toBe(false);
  });

  it('rejects an unavailable rollout profile before reservation', async () => {
    const f = setup(123);
    f.setHook(path => path.endsWith('/capabilities') ? json({ enabled: false }) : undefined);
    await expect(uploadControlledMedia(f.file, options())).rejects.toMatchObject({ code: 'CONTROLLED_UPLOAD_UNAVAILABLE' });
    expect(paths(f.fetch)).toEqual([`${prefix}/capabilities`]);
  });

  it('stops requests and progress after the workspace changes', async () => {
    const f = setup(123), progress = vi.fn(() => { auth.state.activeOrgId = 'org-b'; });
    await expect(uploadControlledMedia(f.file, { ...options(), onProgress: progress })).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(f.fetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    expect(progress).toHaveBeenCalledTimes(1);
  });

  it('uses a fresh signal to confirm server cancellation after a local byte abort', async () => {
    const f = setup(123), controller = new AbortController();
    f.setHook((_path, init) => { if (init?.method === 'PATCH') { controller.abort(); throw new DOMException('Synthetic abort', 'AbortError'); } });
    await expect(uploadControlledMedia(f.file, { ...options(), signal: controller.signal })).rejects.toMatchObject({ code: 'UPLOAD_ABORTED' });
    const cancel = f.fetch.mock.calls.find(([input]) => String(input).endsWith('/cancel'));
    expect(cancel?.[1]?.signal?.aborted).toBe(false);
    expect(cancel?.[1]?.signal).not.toBe(controller.signal);
  });

  it('keeps pending cancellation for status/cancel retry, without uploading again', async () => {
    const f = setup(123), controller = new AbortController();
    f.setHook((path, init) => {
      if (init?.method === 'PATCH') { controller.abort(); throw new DOMException('Synthetic abort', 'AbortError'); }
      if (path.endsWith('/cancel')) { f.setPhase('cancellation-requested'); return json(f.snapshot()); }
      return undefined;
    });
    const error: unknown = await uploadControlledMedia(f.file, { ...options(), signal: controller.signal }).catch((value: unknown) => value);
    expect(error).toMatchObject({ code: 'CONTROLLED_UPLOAD_CANCELLATION_PENDING' });
    const intent = controlledIntentFromError(error);
    expect(intent?.cancelRequested).toBe(true);
    f.setHook(undefined);
    await expect(uploadControlledMedia(f.file, { ...options(), controlledIntent: intent })).rejects.toMatchObject({ code: 'UPLOAD_ABORTED' });
    expect(f.fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  });

  it('reports an adoption-won cancellation race without deleting or claiming cancellation', async () => {
    const f = setup(123), controller = new AbortController();
    f.setHook(path => { if (path.endsWith('/adopt')) { f.setPhase('adopted'); controller.abort(); throw new DOMException('Synthetic abort', 'AbortError'); } });
    await expect(uploadControlledMedia(f.file, { ...options(), signal: controller.signal })).rejects.toMatchObject({ code: 'CONTROLLED_UPLOAD_ALREADY_ADOPTED' });
    expect(paths(f.fetch).some(path => path.endsWith('/cancel'))).toBe(false);
  });

  it('retains the original nonce if cancellation arrives while saving tags after adoption', async () => {
    const f = setup(123), controller = new AbortController();
    f.setHook((path, init) => { if (path === `/v1/media/${id}` && init?.method === 'PATCH') {
      controller.abort(); throw new DOMException('Synthetic metadata abort', 'AbortError');
    } });
    const error: unknown = await uploadMedia(f.file, { ...options(), tags: ['menu'], signal: controller.signal }).catch((value: unknown) => value);
    expect(error).toMatchObject({ code: 'CONTROLLED_UPLOAD_ALREADY_ADOPTED' });
    expect(controlledIntentFromError(error)).toMatchObject({ clientNonce: nonce, grantId: id, cancelRequested: true });
    expect(paths(f.fetch).some(path => path.endsWith('/cancel'))).toBe(false);
  });
});
