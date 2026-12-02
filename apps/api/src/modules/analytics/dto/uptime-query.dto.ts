import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

export type UptimeWindow = '24h' | '7d';

/**
 * Query for `GET /v1/analytics/screens/:id/uptime`. We only support two
 * windows in 5.0 — a proper range-pick lands with the heartbeat-trail table.
 */
export class UptimeQueryDto {
  @ApiPropertyOptional({
    enum: ['24h', '7d'],
    default: '24h',
    description: 'Rolling window to compute uptime over.',
  })
  @IsOptional()
  @IsIn(['24h', '7d'])
  window?: UptimeWindow;
}
