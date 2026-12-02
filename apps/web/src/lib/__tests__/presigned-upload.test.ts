import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PresignedUploadResponse } from '@vewport/shared-types';

vi.mock('../api-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api-client')>(),
  apiPost: vi.fn(),
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: { getState: () => ({ accessToken: 'synthetic-session', activeOrgId: 'fixture', user: { id: 'owner' } }) },
}));

import { apiPost } from '../api-client';
import { PRESIGNED_UPLOAD_THRESHOLD_BYTES, uploadMedia } from '../media-api';
import { uploadRecordingBlob } from '../recordings-api';

class UploadRequest {
  static sent: UploadRequest[] = [];
  readonly headers: Record<string, string> = {};
  readonly upload = { onprogress: null, addEventListener: vi.fn() };
  status = 200;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  url = '';
  body: unknown;
  open(_method: string, url: string): void { this.url = url; }
  setRequestHeader(name: string, value: string): void { this.headers[name] = value; }
  send(body: unknown): void { this.body = body; UploadRequest.sent.push(this); this.onload?.(); }
  abort(): void { this.onabort?.(); }
}

const fixtureMediaId = '16fcfc2a-7c24-4e11-b3ad-a726486edbcb';
const presign: PresignedUploadResponse = {
  uploadUrl: 'https://storage.invalid/owned-upload', contentType: 'audio/mpeg',
  mediaId: fixtureMediaId, objectKey: 'raw/fixture/media-1/menu.mp3',
  expiresAt: '2026-11-02T04:00:00Z', maxBytes: PRESIGNED_UPLOAD_THRESHOLD_BYTES,
};

function largeAudio(): File {
  const file = new File(['tiny test fixture'], 'menu.mp3', { type: 'application/octet-stream' });
  // Route into direct upload without allocating a 200 MiB test buffer.
  Object.defineProperty(file, 'size', { value: PRESIGNED_UPLOAD_THRESHOLD_BYTES });
  return file;
}

beforeEach(() => {
  vi.mocked(apiPost).mockReset();
  UploadRequest.sent = [];
  vi.stubGlobal('XMLHttpRequest', UploadRequest);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('direct upload signed headers', () => {
  it('sends canonical server MIME for ambiguous audio and finalizes only after PUT', async () => {
    const asset = { id: fixtureMediaId };
    vi.mocked(apiPost).mockResolvedValueOnce(presign).mockResolvedValueOnce(asset);
    const file = largeAudio();
    await expect(uploadMedia(file)).resolves.toEqual({ asset, duplicate: false });
    expect(apiPost).toHaveBeenNthCalledWith(1, '/media/presigned-upload', {
      filename: 'menu.mp3', size: PRESIGNED_UPLOAD_THRESHOLD_BYTES, mimeType: 'application/octet-stream',
    }, { signal: undefined, expectedAuthContext: { userId: 'owner', organizationId: 'fixture' } });
    expect(UploadRequest.sent[0]?.headers).toEqual({ 'Content-Type': 'audio/mpeg' });
    expect(UploadRequest.sent[0]?.body).toBe(file);
    expect(UploadRequest.sent[0]?.url).toBe(presign.uploadUrl);
    expect(apiPost).toHaveBeenNthCalledWith(2, `/media/${fixtureMediaId}/finalize`, {}, { signal: undefined, expectedAuthContext: { userId: 'owner', organizationId: 'fixture' } });
  });

  it('refuses a missing signed MIME before sending bytes or finalizing', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce({ ...presign, contentType: undefined });
    await expect(uploadMedia(largeAudio())).rejects.toMatchObject({ code: 'INVALID_UPLOAD_CONTRACT', details: { mediaId: fixtureMediaId } });
    expect(UploadRequest.sent).toHaveLength(0);
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('sends the legacy recording endpoint MIME even when the blob includes codec parameters', async () => {
    const blob = new Blob(['recorded'], { type: 'video/webm;codecs=vp9,opus' });
    await uploadRecordingBlob('https://storage.invalid/recording', blob);
    expect(UploadRequest.sent[0]?.headers).toEqual({ 'Content-Type': 'video/webm' });
    expect(UploadRequest.sent[0]?.body).toBe(blob);
  });
});
