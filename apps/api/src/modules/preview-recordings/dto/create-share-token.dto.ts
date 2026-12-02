import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

/**
 * Session 8.0 Track B — body for `POST /v1/preview-recordings/:id/share-tokens`.
 *
 * `ttlSeconds` is optional. The service falls back to a 7-day default
 * and clamps the upper bound at 90 days regardless of what the client
 * supplies (the validator's `@Max` is a defence in depth — the service
 * also runs `Math.min(...)` so a future direct caller can't sneak past).
 */
export class CreateShareTokenDto {
  @ApiPropertyOptional({
    description: 'Token lifetime in seconds. Defaults to 7 days. Clamped at 90 days.',
    example: 7 * 86_400,
    minimum: 60,
    maximum: 90 * 86_400,
  })
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(90 * 86_400)
  ttlSeconds?: number;
}
