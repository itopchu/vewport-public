import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/**
 * Body of `POST /v1/organizations/me/enrollment-tokens` (pairing-redesign P3.2).
 * An OWNER/ADMIN mints a one-time, expiring, org-scoped enrollment token for
 * no-code screen provisioning. All fields are optional — the service applies safe
 * clamped defaults (24h expiry, single-use). The plaintext token is returned in
 * the response exactly ONCE.
 */
export class CreateEnrollmentTokenDto {
  @ApiPropertyOptional({
    description: 'Operator-facing label for the management list',
    example: 'Lobby fleet — March rollout',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  label?: string;

  @ApiPropertyOptional({
    description:
      'Token lifetime in seconds. Clamped to [300 (5 min), 2592000 (30 days)]; defaults to 86400 (24h).',
    example: 86400,
    minimum: 300,
    maximum: 2592000,
  })
  @IsOptional()
  @IsInt()
  @Min(300)
  @Max(2592000)
  expiresInSeconds?: number;

  @ApiPropertyOptional({
    description:
      'How many screens this token may provision before it is exhausted. Clamped to [1, 500]; defaults to 1 (single-use).',
    example: 1,
    minimum: 1,
    maximum: 500,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  maxUses?: number;
}
