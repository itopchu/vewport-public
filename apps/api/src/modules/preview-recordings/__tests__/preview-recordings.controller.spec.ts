import 'reflect-metadata';
import { BadRequestException, ConflictException, HttpStatus, ValidationPipe } from '@nestjs/common';
import { CreatePendingPreviewRecordingDto } from '../dto/create-pending-preview-recording.dto';
import type { Response } from 'express';
import { PreviewRecordingsController } from '../preview-recordings.controller';
import type { PreviewRecordingsService } from '../preview-recordings.service';

/**
 * Session 8.1 Track A — controller-level tests for the new
 * `GET /v1/preview-recordings/:id/manifest.m3u8` endpoint.
 *
 * The handler is intentionally thin: it delegates the
 * "is the transcode ready?" decision to the service (which throws
 * `ConflictException` on `not-ready`) and emits a 302 redirect to
 * the presigned URL on success. We unit-test exactly that contract.
 *
 * The other endpoints on the controller (createPending, finalize,
 * playback-url, …) already get coverage through the service spec +
 * the e2e harness; we don't re-test them here.
 */

interface MockResponse extends Pick<Response, 'redirect'> {
  redirectCalls: Array<{ status: number; url: string }>;
}

function makeRes(): MockResponse {
  const calls: MockResponse['redirectCalls'] = [];
  const res: MockResponse = {
    redirectCalls: calls,
    redirect(...args: unknown[]): void {
      // express's overload set: `redirect(url)` or `redirect(status, url)`.
      // The controller calls the (status, url) form; assert that.
      if (args.length === 2) {
        calls.push({
          status: args[0] as number,
          url: args[1] as string,
        });
        return;
      }
      calls.push({
        status: HttpStatus.FOUND,
        url: args[0] as string,
      });
    },
  };
  return res;
}

interface ServiceStub {
  service: PreviewRecordingsService;
  getManifestUrlMock: jest.Mock;
}

function makeService(): ServiceStub {
  const getManifestUrlMock = jest.fn();
  // We only stub the methods the test paths exercise; every other
  // method is left as `undefined` because Nest only wires them up at
  // dependency-injection time.
  const service = {
    getManifestUrl: getManifestUrlMock,
  } as unknown as PreviewRecordingsService;
  return { service, getManifestUrlMock };
}

describe('PreviewRecordingsController — Session 8.1 Track A', () => {
  it('GET /:id/manifest.m3u8 issues a 302 to the presigned URL when transcode is ready', async () => {
    const { service, getManifestUrlMock } = makeService();
    getManifestUrlMock.mockResolvedValueOnce(
      'https://s3.signed/master.m3u8?token=abc',
    );
    const controller = new PreviewRecordingsController(service);
    const res = makeRes();

    await controller.getManifest(
      'org-1',
      'rec-1',
      res as unknown as Response,
    );

    expect(getManifestUrlMock).toHaveBeenCalledTimes(1);
    expect(getManifestUrlMock).toHaveBeenCalledWith('org-1', 'rec-1');
    expect(res.redirectCalls).toHaveLength(1);
    expect(res.redirectCalls[0].status).toBe(HttpStatus.FOUND);
    expect(res.redirectCalls[0].url).toBe(
      'https://s3.signed/master.m3u8?token=abc',
    );
  });

  it('GET /:id/manifest.m3u8 propagates 409 TRANSCODE_NOT_READY when service throws ConflictException', async () => {
    const { service, getManifestUrlMock } = makeService();
    // The service raises ConflictException on every "not ready" call;
    // we use `mockImplementation` (not `mockRejectedValueOnce`) so the
    // exception fires both on the `rejects.toBeInstanceOf` assertion
    // AND the second invocation that inspects the payload.
    const conflict = new ConflictException({
      code: 'TRANSCODE_NOT_READY',
      status: 'processing',
      message: 'HLS transcode is processing — no manifest available',
    });
    getManifestUrlMock.mockImplementation(async () => {
      throw conflict;
    });
    const controller = new PreviewRecordingsController(service);
    const res = makeRes();

    await expect(
      controller.getManifest('org-1', 'rec-1', res as unknown as Response),
    ).rejects.toBeInstanceOf(ConflictException);

    // The exception payload must carry the TRANSCODE_NOT_READY code —
    // the api filter converts it into the JSON envelope the client
    // (recordings-api.ts#getRecordingManifestUrl) consumes. We pull
    // the response off the same exception instance the service
    // produced (the `mockImplementation` re-throws it on every call).
    const response = conflict.getResponse() as {
      code?: string;
      status?: string;
      message?: string;
    };
    expect(response.code).toBe('TRANSCODE_NOT_READY');
    expect(response.status).toBe('processing');

    // No redirect should have been issued.
    expect(res.redirectCalls).toHaveLength(0);
  });
});


describe('recording exact-size request validation', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
  const meta = { type: 'body' as const, metatype: CreatePendingPreviewRecordingDto };
  const body = { name: 'Capture', targetScreenIds: [], startedAt: '2026-11-02T04:00:00Z' };
  it.each([undefined, null, 0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1])('refuses size %s including a legacy missing-size request', async (sizeBytes) => {
    await expect(pipe.transform({ ...body, sizeBytes }, meta)).rejects.toBeInstanceOf(BadRequestException);
  });
  it('retains a valid exact length', async () => {
    await expect(pipe.transform({ ...body, sizeBytes: 1234 }, meta)).resolves.toMatchObject({ sizeBytes: 1234 });
  });
});
