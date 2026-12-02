import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Shared keyset-pagination query for every read-only `/admin/<resource>`
 * cross-org listing. `cursor` is an opaque base64 token encoding
 * `{ createdAt, id }` of the last row in the previous page — same shape
 * as the per-org listings on designs/video-walls/media/playlists.
 *
 * `orgId` / `userId` are optional filters. Resources without per-client
 * ownership (Playlist, Screen — Phase 4b not yet shipped) silently
 * ignore `userId` rather than erroring; the frontend hides the filter
 * for those tabs.
 */
export class AdminContentQueryDto {
  @ApiPropertyOptional({
    description: 'Filter by organization id',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  orgId?: string;

  @ApiPropertyOptional({
    description:
      'Filter by uploader/creator user id. Silently ignored for resources without per-client ownership (playlists, screens).',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    description: 'Case-insensitive substring match against the resource name',
    maxLength: 255,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(255)
  q?: string;

  @ApiPropertyOptional({
    description:
      'Lower bound (inclusive) on createdAt, ISO-8601. Composes with keyset pagination.',
    example: '2026-06-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  dateFrom?: string;

  @ApiPropertyOptional({
    description: 'Upper bound (exclusive) on createdAt, ISO-8601.',
    example: '2026-06-12T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  dateTo?: string;

  @ApiPropertyOptional({ description: 'Opaque cursor from previous response.', maxLength: 512 })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 24 })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null || value === '' ? 24 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 24;
}

/** Sub-DTO for the orgs / users picker dropdowns. */
export class AdminPickerQueryDto {
  @ApiPropertyOptional({
    description: 'Case-insensitive substring search',
    maxLength: 255,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(255)
  q?: string;

  /** Restrict the user picker to one org (admin/users only). */
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  orgId?: string;
}
