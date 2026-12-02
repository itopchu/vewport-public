import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
} from '@vewport/shared-types';
import { SUPPORTED_TIMEZONES } from '../../organizations/dto/update-organization.dto';

const TIME_OF_DAY_REGEX = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

/**
 * Sentinel `content_id` for SLEEP schedules. The `schedules.content_id`
 * column is a NOT-NULL `uuid`, but a SLEEP schedule has no content target —
 * the screen simply blanks for the window. Rather than migrate the column to
 * nullable, SLEEP rows store the all-zero UUID. The resolver never looks it
 * up (it returns a `kind:'sleep'` payload directly), so the sentinel is inert
 * data — it just satisfies the NOT-NULL constraint.
 */
export const SLEEP_CONTENT_ID = '00000000-0000-0000-0000-000000000000';

export class CreateScheduleDto {
  @ApiProperty({ example: 'Office hours rotation', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @Length(1, 255)
  name!: string;

  @ApiProperty({ enum: ScheduleTargetType })
  @IsEnum(ScheduleTargetType)
  targetType!: ScheduleTargetType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  targetId!: string;

  @ApiProperty({ enum: ScheduleContentType })
  @IsEnum(ScheduleContentType)
  contentType!: ScheduleContentType;

  @ApiPropertyOptional({
    description:
      'Content reference, required for every content type EXCEPT SLEEP. For PLAYLIST it is a playlist UUID (existence is enforced server-side in validateScheduleDto); for LIVESTREAM it is the stream URL — so it is validated here as a non-empty string, not a UUID. SLEEP schedules have no content target — omit it and the server persists the all-zero sentinel UUID to satisfy the NOT-NULL column.',
    maxLength: 2048,
    nullable: true,
  })
  @ValidateIf((o: { contentType?: ScheduleContentType }) => o.contentType !== ScheduleContentType.SLEEP)
  @IsString()
  @Length(1, 2048)
  contentId?: string;

  @ApiProperty({ enum: ScheduleRecurrence })
  @IsEnum(ScheduleRecurrence)
  recurrence!: ScheduleRecurrence;

  @ApiPropertyOptional({ description: 'ISO 8601; required for ONCE recurrence', nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsDateString()
  startsAt?: string | null;

  @ApiPropertyOptional({ description: 'ISO 8601; required for ONCE recurrence', nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsDateString()
  endsAt?: string | null;

  @ApiPropertyOptional({ description: "'HH:mm' or 'HH:mm:ss' (null = all day)", nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @Matches(TIME_OF_DAY_REGEX)
  startTimeOfDay?: string | null;

  @ApiPropertyOptional({ description: "'HH:mm' or 'HH:mm:ss' (null = all day)", nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @Matches(TIME_OF_DAY_REGEX)
  endTimeOfDay?: string | null;

  @ApiPropertyOptional({
    description: 'ISO day-of-week (1..7, Mon..Sun); required for WEEKLY',
    type: [Number],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(7)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  daysOfWeek?: number[];

  @ApiPropertyOptional({
    description:
      '1..31 (MONTHLY only). Must be null when `monthlyLastDayOfMonth` is true. For months that are shorter than the chosen day (e.g. 31 in February) the schedule simply does not fire that month — use `monthlyLastDayOfMonth` to always hit the month end.',
    minimum: 1,
    maximum: 31,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf(
    (o: { monthlyLastDayOfMonth?: boolean }, v: unknown) =>
      v !== null && v !== undefined && o.monthlyLastDayOfMonth !== true,
  )
  @IsInt()
  @Min(1)
  @Max(31)
  monthlyDayOfMonth?: number | null;

  @ApiPropertyOptional({
    description:
      'MONTHLY recurrence lift that fires on the last calendar day of the month (28/29 Feb, 30/31 for the long months). Mutually exclusive with `monthlyDayOfMonth`.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  monthlyLastDayOfMonth?: boolean;

  @ApiPropertyOptional({
    description:
      'IANA timezone override (e.g. "Europe/Amsterdam") for this rule\'s recurring day-parting / weekly / monthly windows. Omit or null to inherit the organization timezone (settings.timezone), which itself defaults to "UTC". Has no effect on absolute startsAt/endsAt, which are always UTC.',
    enum: SUPPORTED_TIMEZONES,
    example: 'Europe/Amsterdam',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @Matches(/^[A-Za-z]+(?:\/[A-Za-z_+-]+){0,2}$/, {
    message: 'timezone must look like "Region/City" (IANA format)',
  })
  @IsIn(SUPPORTED_TIMEZONES as readonly string[], {
    message: 'timezone must be one of the supported values',
  })
  timezone?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 100, default: 50 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  priority?: number;
}
