import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { SnapshotUploadUrlDto } from '../dto/snapshot-upload-url.dto';
import { ScreenSnapshotsController } from '../screen-snapshots.controller';
import type { ScreenSnapshotsService } from '../screen-snapshots.service';
import { SnapshotState } from '../dto/snapshot-state.enum';
import type { Screen } from '../../screens/entities/screen.entity';

const ownScreen = { id: 'scr-1', organizationId: 'org-1' } as Screen;
const otherScreen = { id: 'scr-2', organizationId: 'org-1' } as Screen;

function buildController(serviceOverrides: Partial<ScreenSnapshotsService> = {}) {
  const service: Partial<ScreenSnapshotsService> = {
    issueUploadUrl: jest.fn().mockResolvedValue({
      uploadUrl: 'u',
      key: 'k',
      contentType: 'image/jpeg',
      maxBytes: 60_000,
      expiresAt: new Date().toISOString(),
    }),
    commit: jest.fn().mockResolvedValue({ skipped: false, updatedAt: new Date().toISOString() }),
    ...serviceOverrides,
  };
  return {
    service,
    controller: new ScreenSnapshotsController(service as ScreenSnapshotsService),
  };
}

describe('ScreenSnapshotsController.issueUploadUrl', () => {
  it('returns the bundle when the token-bound screen matches the URL', async () => {
    const { controller, service } = buildController();
    const res = await controller.issueUploadUrl(ownScreen, 'scr-1', { byteSize: 12_345 });
    expect(res.success).toBe(true);
    expect(service.issueUploadUrl).toHaveBeenCalledWith(ownScreen, 12_345);
  });

  it('rejects when the URL screen id does not match the bearer-token screen', async () => {
    const { controller, service } = buildController();
    await expect(controller.issueUploadUrl(ownScreen, 'scr-2', { byteSize: 12_345 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(service.issueUploadUrl).not.toHaveBeenCalled();
  });
});

describe('ScreenSnapshotsController.commit', () => {
  const validHash = 'a'.repeat(64);

  it('forwards the body to the service when ownership checks pass', async () => {
    const { controller, service } = buildController();
    const res = await controller.commit(ownScreen, 'scr-1', {
      contentHash: validHash,
      byteSize: 12_345,
      state: SnapshotState.AVAILABLE,
    });
    expect(res.success).toBe(true);
    expect(service.commit).toHaveBeenCalledWith(ownScreen, expect.objectContaining({ contentHash: validHash }));
  });

  it('refuses commits whose URL screen id does not match the bearer-token screen', async () => {
    const { controller, service } = buildController();
    await expect(
      controller.commit(otherScreen, 'scr-1', {
        contentHash: validHash,
        byteSize: 12_345,
        state: SnapshotState.AVAILABLE,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(service.commit).not.toHaveBeenCalled();
  });
});


describe('SnapshotUploadUrlDto under the production validation options', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
  const metadata = { type: 'body' as const, metatype: SnapshotUploadUrlDto };
  it.each([{}, { byteSize: 0 }, { byteSize: -1 }, { byteSize: 60_001 }, { byteSize: 1.5 }, { byteSize: Infinity }, { byteSize: null }, { byteSize: 1, storageKey: 'foreign' }])('refuses malformed input %j', async (body) => {
    await expect(pipe.transform(body, metadata)).rejects.toBeInstanceOf(BadRequestException);
  });
  it('retains a valid exact byte length', async () => {
    await expect(pipe.transform({ byteSize: 60_000 }, metadata)).resolves.toMatchObject({ byteSize: 60_000 });
  });
});
