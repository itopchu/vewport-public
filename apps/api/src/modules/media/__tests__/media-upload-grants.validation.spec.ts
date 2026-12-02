import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { MAX_DIRECT_UPLOAD_BYTES, MediaType } from '@vewport/shared-types';
import { envSchema } from '../../../config/app.config';
import { ReserveMediaUploadGrantDto } from '../dto/reserve-media-upload-grant.dto';
import { MediaService } from '../media.service';

const valid = { clientNonce: '2df88909-7784-41d4-a209-d842ed4d8721', filename: 'menu.mp3', size: 1024, mimeType: 'audio/mpeg' };
const errors = (input: unknown) => validateSync(plainToInstance(ReserveMediaUploadGrantDto, input), { whitelist: true, forbidNonWhitelisted: true });

describe('controlled upload preparation input', () => {
  it('accepts a complete, bounded intent', () => { expect(errors(valid)).toEqual([]); });
  it.each([
    { ...valid, clientNonce: 'not-an-id' }, { ...valid, size: 0 }, { ...valid, size: 1.5 },
    { ...valid, size: MAX_DIRECT_UPLOAD_BYTES + 1 }, { ...valid, filename: '' },
    { ...valid, filename: 'unsafe\nname.mp3' }, { ...valid, mimeType: 'not-a-mime' },
    { ...valid, storageKey: 'forged/key' }, { ...valid, state: 'reserved' },
  ])('rejects malformed or injected input %j', input => { expect(errors(input).length).toBeGreaterThan(0); });

  // The shared policy is pure: no repository/storage constructor is needed.
  const media = Object.create(MediaService.prototype) as MediaService;
  it('reuses canonical ambiguous-audio MIME selection', () => {
    expect(media.validateDirectUploadInput({ ...valid, mimeType: 'application/octet-stream' })).toEqual({ mediaType: MediaType.AUDIO, mimeType: 'audio/mpeg' });
  });
  it.each([
    { ...valid, filename: 'art.svg', mimeType: 'image/svg+xml' },
    { ...valid, size: MAX_DIRECT_UPLOAD_BYTES + 1 }, { ...valid, size: Number.NaN },
    { ...valid, filename: 'unsafe\u0000name.mp3' }, { ...valid, mimeType: 'application/x-unknown' },
  ])('refuses unsupported internal input before a reservation %j', input => {
    expect(() => media.validateDirectUploadInput(input)).toThrow(BadRequestException);
  });
  const limits = z.object({
    UPLOAD_GRANT_TTL_SECONDS: envSchema.shape.UPLOAD_GRANT_TTL_SECONDS,
    UPLOAD_GRANT_MAX_ACTIVE: envSchema.shape.UPLOAD_GRANT_MAX_ACTIVE,
    UPLOAD_GRANT_MAX_RETAINED: envSchema.shape.UPLOAD_GRANT_MAX_RETAINED,
  });
  it('has finite configurable preparation bounds', () => {
    expect(limits.parse({})).toEqual({ UPLOAD_GRANT_TTL_SECONDS: 3600, UPLOAD_GRANT_MAX_ACTIVE: 20, UPLOAD_GRANT_MAX_RETAINED: 10_000 });
  });
  it.each([{ UPLOAD_GRANT_TTL_SECONDS: 0 }, { UPLOAD_GRANT_MAX_ACTIVE: 0 }, { UPLOAD_GRANT_MAX_RETAINED: 100_001 }])('rejects an unbounded or invalid preparation configuration %j', input => {
    expect(limits.safeParse(input).success).toBe(false);
  });
});
