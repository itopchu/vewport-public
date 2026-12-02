import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

/**
 * Kind-specific condition payload for a notification rule.
 *
 * Every field is optional here: class-validator cannot branch on the
 * sibling `kind` field, so the DTO declares all per-kind tunables and
 * each is range-checked *if present*. `NotificationRulesService` then
 * enforces kind↔conditions coherence — that `SCREEN_OFFLINE` carries
 * `minutes`, `STORAGE_THRESHOLD` carries `percent`, and
 * `PAIRING_CODE_EXPIRED` carries neither — rejecting a mismatch with a
 * 400. This split keeps the numeric bounds declarative while still
 * guaranteeing a well-formed `conditions` JSONB per kind.
 */
export class NotificationConditionsDto {
  @ApiPropertyOptional({
    description:
      'SCREEN_OFFLINE only — minutes a screen may go unseen before it counts as offline.',
    example: 15,
    minimum: 1,
    maximum: 10_080,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_080)
  minutes?: number;

  @ApiPropertyOptional({
    description:
      'STORAGE_THRESHOLD only — storage-usage percentage at or above which the rule fires.',
    example: 90,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  percent?: number;
}
