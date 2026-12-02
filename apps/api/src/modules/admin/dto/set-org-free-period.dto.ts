import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, IsOptional, IsString, Length, ValidateIf } from 'class-validator';

/**
 * Body for `PATCH /admin/orgs/:id/free-period` — the platform-staff lever
 * that sets, extends, or clears an organization's FREE-period expiry
 * without raw prod SQL.
 *
 * `freeExpiresAt` is REQUIRED but nullable:
 *  - an ISO-8601 instant stamps the explicit `free_expires_at` column
 *    (a FUTURE date extends/unlocks; a PAST date is a deliberate lock —
 *    allowed, but loudly logged);
 *  - `null` clears the column back to the lazy default
 *    (`createdAt` + FREE_PERIOD_MONTHS).
 * A missing field fails validation — "didn't say" must never silently
 * mean "clear".
 */
export class SetOrgFreePeriodDto {
  @ApiProperty({
    description:
      'New FREE-period expiry (ISO-8601), or null to clear the explicit ' +
      'value back to the lazy default (createdAt + FREE_PERIOD_MONTHS). ' +
      'Past dates are accepted (deliberate lock) and logged as such.',
    example: '2026-09-01T00:00:00.000Z',
    nullable: true,
    type: String,
  })
  @ValidateIf((o: SetOrgFreePeriodDto) => o.freeExpiresAt !== null)
  @IsISO8601()
  freeExpiresAt!: string | null;

  @ApiPropertyOptional({
    description:
      'Optional note for the platform audit trail (e.g. "goodwill extension ' +
      '— support ticket #812").',
    minLength: 5,
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @Length(5, 1000)
  reason?: string;
}
