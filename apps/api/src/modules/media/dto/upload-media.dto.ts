import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, IsString } from 'class-validator';

/**
 * Multipart form body shape for `POST /v1/media/upload`. The file itself is
 * captured by `FileInterceptor('file')`; this DTO only carries the optional
 * metadata fields shipped alongside it.
 */
export class UploadMediaDto {
  @ApiPropertyOptional({
    description:
      'Optional comma-separated tag list (form fields arrive as strings, so CSV is cheaper than repeated keys).',
    type: [String],
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (Array.isArray(value)) return value as string[];
    if (typeof value === 'string') {
      return value
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
    }
    return undefined;
  })
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  tags?: string[];
}
