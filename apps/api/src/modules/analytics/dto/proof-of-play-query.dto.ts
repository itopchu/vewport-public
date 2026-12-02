import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

export type ProofOfPlayFormat = 'json' | 'csv';

/**
 * Query parameters for `GET /v1/analytics/proof-of-play`.
 *
 * Keyset pagination: the opaque `cursor` is a base64url-encoded JSON blob
 * `{ startedAt, id }` pointing at the last row of the previous page. The
 * service decodes it in the service layer so the controller stays thin.
 */
export class ProofOfPlayQueryDto {
  @ApiPropertyOptional({
    description: 'ISO-8601 lower bound (inclusive) on started_at.',
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    description: 'ISO-8601 upper bound (exclusive) on started_at.',
  })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter to a single screen.' })
  @IsOptional()
  @IsUUID()
  screenId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter to a single design.' })
  @IsOptional()
  @IsUUID()
  designId?: string;

  @ApiPropertyOptional({
    enum: ['json', 'csv'],
    default: 'json',
    description: 'Response format. `csv` returns a StreamableFile download.',
  })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: ProofOfPlayFormat;

  @ApiPropertyOptional({
    description: 'Opaque keyset cursor from a prior response.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({
    description: 'Page size (1-500).',
    default: 50,
    minimum: 1,
    maximum: 500,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  pageSize?: number;
}
