import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUrl, Length, MaxLength } from 'class-validator';
import { IsPublicUrl } from '../../../common/validators/is-public-url.validator';

/**
 * Body for `POST /v1/agent/media/from-url` (P3). Imports a public image/PDF URL
 * (e.g. an AI-generated image hosted by the agent's provider) into the media
 * library. SSRF-guarded server-side; re-importing the same URL upserts in place.
 */
export class ImportFromUrlDto {
  @ApiProperty({
    description: 'Public http(s) URL of the image/PDF to import.',
    format: 'uri',
    maxLength: 2048,
    example: 'https://example.com/generated/poster.png',
  })
  @IsString()
  @MaxLength(2048)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @IsPublicUrl()
  url!: string;

  @ApiPropertyOptional({
    description: 'Library name for the asset (defaults to the URL filename).',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  name?: string;
}
