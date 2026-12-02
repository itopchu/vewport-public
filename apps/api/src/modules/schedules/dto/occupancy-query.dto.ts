import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, Matches } from 'class-validator';

/**
 * Query params for `GET /v1/schedules/occupancy`. `weekStart` is a bare civil
 * date ('YYYY-MM-DD') interpreted as local midnight in the screen org's
 * timezone — NOT a UTC instant — so the returned 7-day grid lines up with the
 * tenant's wall-clock week.
 */
export class OccupancyQueryDto {
  @ApiProperty({ format: 'uuid', description: 'Screen whose occupancy to resolve' })
  @IsUUID()
  screenId!: string;

  @ApiProperty({
    example: '2026-07-20',
    description:
      "Local calendar date the week starts on ('YYYY-MM-DD'), interpreted at local midnight in the org timezone.",
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: "weekStart must be a 'YYYY-MM-DD' calendar date",
  })
  weekStart!: string;
}
