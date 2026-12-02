import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsMimeType,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

/**
 * Session 8.1 Track B — body for
 * `POST /v1/preview-recordings/multipart-init`.
 *
 * The DTO only validates well-formedness. The service enforces the real
 * constraints:
 *   - `totalBytes` must fit under the org's storage quota AND the plan's
 *     per-file cap.
 *   - `partSize` (when supplied) must be ≥ 5 MiB (S3's minimum for a
 *     non-final part) and ≤ 5 GiB (S3's per-part hard cap).
 *
 * S3 also enforces ≤ 10,000 parts per upload — the service computes the
 * resulting part count from `totalBytes / partSize` and rejects payloads
 * that would exceed that limit before signing.
 */
export class InitMultipartRecordingDto {
  @ApiProperty({
    description: 'Total expected bytes of the assembled webm blob',
    example: 524_288_000,
    minimum: 1,
    // 16 GB ceiling — generous enough for 4-hour 4K@60 captures while
    // still bounded so a hostile client cannot ask us to sign an
    // effectively-unbounded multipart upload.
    maximum: 16 * 1024 * 1024 * 1024,
  })
  @IsInt()
  @Min(1)
  @Max(16 * 1024 * 1024 * 1024)
  totalBytes!: number;

  @ApiPropertyOptional({
    description:
      'Bytes per part. Defaults to 8 MiB. Must be at least 5 MiB (S3 minimum)' +
      ' and at most 5 GiB (S3 maximum).',
    example: 8 * 1024 * 1024,
    minimum: 5 * 1024 * 1024,
    maximum: 5 * 1024 * 1024 * 1024,
  })
  @IsOptional()
  @IsInt()
  @Min(5 * 1024 * 1024)
  @Max(5 * 1024 * 1024 * 1024)
  partSize?: number;

  @ApiProperty({
    description: 'MIME type of the upload (must be a video/* string)',
    example: 'video/webm',
  })
  @IsString()
  @IsMimeType()
  @Matches(/^video\/[a-z0-9.+;= -]+$/i, {
    message: 'mimeType must be a video/* MIME string',
  })
  mimeType!: string;

  @ApiPropertyOptional({
    description: 'Designer-side correlation id for the screen this preview targets',
    example: '11111111-1111-1111-1111-111111111111',
  })
  @IsOptional()
  @IsUUID('all')
  screenId?: string;

  @ApiPropertyOptional({
    description: 'Designer-side correlation id for the live-preview session',
    example: 'session-2026-04-26-13-04',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  sessionId?: string;
}
