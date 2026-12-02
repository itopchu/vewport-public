import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Keyset pagination + search query for `GET /v1/video-walls`.
 *
 * `cursor` is an opaque base64 token encoding `{ createdAt, id }` of the
 * last row in the previous page — the server issues the token and the
 * client sends it back unchanged. Mirrors `ListDesignsQueryDto`.
 */
export class VideoWallQueryDto {
  @ApiPropertyOptional({
    description: 'Items per page',
    minimum: 1,
    maximum: 100,
    default: 20,
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null || value === '' ? 20 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 20;

  @ApiPropertyOptional({
    description: 'Opaque cursor from the previous page response (`nextCursor`).',
    maxLength: 512,
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @ApiPropertyOptional({
    description: 'Case-insensitive substring match against the video-wall name',
    maxLength: 255,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(255)
  search?: string;
}
