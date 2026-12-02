import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsMimeType,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';

/**
 * Session 6.3 / Track B — body for `POST /v1/media/presigned-upload`.
 *
 * This DTO only validates that the values are well-formed. The service
 * enforces the real constraints:
 *
 *   - `mimeType` must be in the image/video allow-list.
 *   - `size` must fit under the org's storage quota AND the plan's
 *     per-file cap.
 *
 * We still bound `size` here at 5 GB so a hostile client cannot convince
 * S3 to issue a signature for an effectively-unbounded upload.
 */
export class PresignedUploadDto {
  @ApiProperty({
    description: 'Original filename (shown in the media library list)',
    example: 'product-reel-4k.mp4',
    maxLength: 255,
  })
  @IsString()
  @Length(1, 255)
  filename!: string;

  @ApiProperty({
    description: 'Content length in bytes (must equal the eventual PUT body size)',
    example: 314_572_800,
    minimum: 1,
    maximum: 5 * 1024 * 1024 * 1024,
  })
  @IsInt()
  @Min(1)
  @Max(5 * 1024 * 1024 * 1024)
  size!: number;

  @ApiProperty({
    description: 'MIME type; must match the image/video allow-list',
    example: 'video/mp4',
  })
  @IsMimeType()
  mimeType!: string;
}
