import { ApiProperty } from '@nestjs/swagger';
import {
  ScheduleContentType,
  type ScheduleOccupancy,
  type ScheduleOccupancyDay,
  type ScheduleOccupancySegment,
} from '@vewport/shared-types';

/**
 * Swagger response shapes for `GET /v1/schedules/occupancy`. These classes
 * mirror the `@vewport/shared-types` occupancy interfaces one-for-one so the
 * generated OpenAPI doc carries the full nested structure. The service returns
 * the plain shared-type objects; these classes exist purely for `@ApiProperty`
 * documentation.
 */
export class ScheduleOccupancySegmentDto implements ScheduleOccupancySegment {
  @ApiProperty({ description: 'Minutes since local midnight where the winner starts (0..1440)' })
  startMinute!: number;

  @ApiProperty({ description: 'Minutes since local midnight where the winner ends (0..1440, exclusive)' })
  endMinute!: number;

  @ApiProperty({ enum: ScheduleContentType })
  contentType!: ScheduleContentType;

  @ApiProperty({ description: 'Playlist UUID, livestream URL, or SLEEP sentinel — interpreted per contentType' })
  contentId!: string;

  @ApiProperty({ format: 'uuid' })
  scheduleId!: string;

  @ApiProperty()
  scheduleName!: string;

  @ApiProperty({ minimum: 0, maximum: 100 })
  priority!: number;
}

export class ScheduleOccupancyDayDto implements ScheduleOccupancyDay {
  @ApiProperty({ example: '2026-07-20', description: "Civil date 'YYYY-MM-DD' in the occupancy timezone" })
  date!: string;

  @ApiProperty({ type: [ScheduleOccupancySegmentDto] })
  segments!: ScheduleOccupancySegmentDto[];
}

export class ScheduleOccupancyDto implements ScheduleOccupancy {
  @ApiProperty({ format: 'uuid' })
  screenId!: string;

  @ApiProperty({ example: 'Europe/Amsterdam', description: 'IANA zone the winners were resolved + laid out in' })
  timezone!: string;

  @ApiProperty({ example: '2026-07-20' })
  weekStart!: string;

  @ApiProperty({ type: [ScheduleOccupancyDayDto] })
  days!: ScheduleOccupancyDayDto[];
}
