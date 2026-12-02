import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import type { ScreenActivityGranularity } from '@vewport/shared-types';

/**
 * Query for `GET /v1/analytics/screens/:id/activity`. Granularity
 * selects bucket size + window: recent2h = last 2h in 15-min buckets,
 * hour = last 24h hourly, day = last 30d daily, week = last 12w weekly.
 */
export class ActivityQueryDto {
  @ApiPropertyOptional({
    enum: ['recent2h', 'hour', 'day', 'week'],
    default: 'day',
    description: 'Bucket size for the activity timeline.',
  })
  @IsOptional()
  @IsIn(['recent2h', 'hour', 'day', 'week'])
  granularity?: ScreenActivityGranularity;
}
