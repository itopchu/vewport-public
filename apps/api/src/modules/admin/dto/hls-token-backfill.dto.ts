import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

/**
 * Body of `POST /v1/admin/maintenance/hls-token-backfill` — one batch of the
 * admin-triggered sweep that authors missing `-token.m3u8` HLS manifest twins
 * for legacy assets (see `HlsTokenBackfillService`).
 *
 * `limit` caps how many unmarked assets one call processes (each asset costs
 * one storage read + write per rung playlist + master); the operator loops on
 * the response's `remaining` counter until it reaches 0. `dryRun` only counts
 * — no storage puts, no row updates.
 */
export class HlsTokenBackfillDto {
  @ApiPropertyOptional({
    description:
      'Maximum number of unmarked assets to backfill in this batch (loop on `remaining` until 0).',
    minimum: 1,
    maximum: 500,
    default: 50,
    example: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  @ApiPropertyOptional({
    description:
      'When true, only scan and count candidates — author no twins and persist no markers.',
    default: false,
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
