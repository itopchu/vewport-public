import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsUrl, Max, Min } from 'class-validator';

/**
 * Request body for `POST /v1/billing/checkout/custom` — the self-serve Custom
 * tier. The client chooses a quantity only; the server resolves the metered
 * Stripe price id (€5 screen-unit) and computes the charge. Each screen-unit
 * carries 1 screen + 5 GB (bound together). Team membership is unlimited on
 * every plan (ADR-174) — there is no seat quantity.
 */
export class CreateCustomCheckoutDto {
  @ApiProperty({
    description:
      'Number of screen-units. Each is 1 screen + 5 GB. Minimum 1; self-serve caps at 500 (larger fleets go through sales).',
    example: 3,
    minimum: 1,
    maximum: 500,
  })
  @IsInt()
  @Min(1)
  @Max(500)
  screens!: number;

  @ApiPropertyOptional({
    description: 'Absolute URL Stripe should redirect to on successful checkout',
    example: 'https://app.vewport.com/billing?status=success',
  })
  @IsOptional()
  @IsUrl({ require_tld: false })
  successUrl?: string;

  @ApiPropertyOptional({
    description: 'Absolute URL Stripe should redirect to if the customer cancels',
    example: 'https://app.vewport.com/billing?status=cancel',
  })
  @IsOptional()
  @IsUrl({ require_tld: false })
  cancelUrl?: string;
}
