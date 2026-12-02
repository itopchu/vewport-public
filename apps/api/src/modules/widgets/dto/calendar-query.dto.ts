import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
} from 'class-validator';

export class CalendarQueryDto {
  @ApiProperty({
    description: 'Public iCalendar (.ics) URL to parse',
    example: 'https://calendar.google.com/calendar/ical/example/public/basic.ics',
  })
  @IsString()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  url!: string;

  @ApiPropertyOptional({
    description: 'Maximum number of upcoming events to return (clamped to 1..20)',
    example: 5,
    minimum: 1,
    maximum: 20,
    default: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  count?: number;

  @ApiPropertyOptional({
    description:
      'When true, also include events that have already started but not yet ended (currently-ongoing) — not just future ones. Used by the room-status door panel to know a room is busy right now.',
    type: Boolean,
    default: false,
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  includeOngoing?: boolean;
}
