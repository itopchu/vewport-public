import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';

/**
 * Body for the moderation TAKEDOWN direction (disable / suspend). The
 * reason is REQUIRED — it is written to the platform audit trail and (for
 * content takedowns) shown to the owning operator as
 * "Disabled by Vewport: <reason>", so an empty or throwaway reason is
 * never acceptable.
 */
export class ModerationActionDto {
  @ApiProperty({
    description:
      'Why this target is being disabled/suspended. Recorded in the platform audit log; shown to the owning operator for content takedowns.',
    example: 'Reported copyrighted imagery — DMCA notice #4821',
    minLength: 5,
    maxLength: 1000,
  })
  @IsString()
  @IsNotEmpty()
  @Length(5, 1000)
  reason!: string;
}

/**
 * Body for the moderation LIFT direction (enable / unsuspend). The reason
 * is optional here — re-enabling restores the operator's own content — but
 * when supplied it is audit-logged with the same length rules.
 */
export class ModerationLiftDto {
  @ApiPropertyOptional({
    description:
      'Optional note for the audit trail (e.g. "appeal accepted").',
    minLength: 5,
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @Length(5, 1000)
  reason?: string;
}

/**
 * Query for the SUPER_ADMIN screen inspector's proof-of-play feed:
 * `GET /admin/screens/:id/proof-of-play?from&to&pageSize`. `from`/`to`
 * bound `started_at` (inclusive lower, exclusive upper); pageSize is
 * capped at 100 — the inspector shows recent evidence, not an export
 * (the org-scoped CSV endpoint covers bulk needs).
 */
export class AdminProofOfPlayQueryDto {
  @ApiPropertyOptional({
    description: 'Lower bound (inclusive) on event start time, ISO-8601.',
    example: '2026-06-11T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    description: 'Upper bound (exclusive) on event start time, ISO-8601.',
    example: '2026-06-12T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 100 })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null || value === '' ? 100 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 100;
}
