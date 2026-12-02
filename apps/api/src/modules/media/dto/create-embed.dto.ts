import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Body for `POST /v1/media/embed`. Creates an EMBED media asset from an
 * external URL (YouTube / Vimeo / generic webpage) framed as a sandboxed
 * iframe — no bytes are uploaded and no bucket object is created.
 *
 * `@IsUrl` enforces an absolute http(s) URL up front; the service performs
 * the authoritative `detectEmbed` validation (and rejects anything that
 * isn't a usable embed) so the renderer's transform is the single source of
 * truth.
 */
export class CreateEmbedDto {
  @ApiProperty({
    description: 'External URL to embed (http/https). YouTube, Vimeo, or a generic webpage.',
    example: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    maxLength: 2048,
  })
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(2048)
  url!: string;

  @ApiPropertyOptional({
    description: 'Display name for the asset. Defaults to the URL host when omitted.',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ description: 'Tag array', type: [String], maxItems: 32 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  tags?: string[];

  @ApiPropertyOptional({
    description:
      'P1b — iframe-reload cadence in seconds (60..86400). Lets a published Google Slides deck / Power BI report pick up edits on screen. Omit for no periodic reload.',
    minimum: 60,
    maximum: 86_400,
    example: 1800,
  })
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(86_400)
  refreshSeconds?: number;
}
