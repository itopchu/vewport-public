import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { BillingPlan } from '@vewport/shared-types';

/**
 * Request body for `POST /v1/billing/checkout`.
 *
 * Provide EITHER `plan` (preferred — the server resolves the matching
 * Stripe price from its per-environment price map) OR the legacy `priceId`
 * (a raw Stripe price id). Either way the value is validated server-side
 * against the configured allow-list before any Stripe call — a client can
 * never check an org out onto an unintended SKU. At least one of the two
 * must be supplied.
 */
export class CreateCheckoutSessionDto {
  @ApiPropertyOptional({
    description:
      'The plan to subscribe to. The server resolves the Stripe price from its per-environment price map. Preferred over `priceId`.',
    enum: BillingPlan,
    enumName: 'BillingPlan',
    example: BillingPlan.STARTER,
  })
  @IsOptional()
  @IsEnum(BillingPlan)
  plan?: BillingPlan;

  @ApiPropertyOptional({
    description:
      'DEPRECATED: a raw Stripe price id. Still accepted for backward compatibility but validated against the server allow-list. Prefer `plan`. Required only when `plan` is omitted.',
    example: 'price_1OabcDEF',
    maxLength: 128,
  })
  @ValidateIf((o: CreateCheckoutSessionDto) => o.plan === undefined)
  @IsString()
  @MaxLength(128)
  priceId?: string;

  @ApiPropertyOptional({
    description:
      "Billing interval for the `plan` form. 'month' (default) uses the monthly price; 'year' uses the annual price and is rejected when the plan has no annual SKU configured. Ignored when `priceId` is supplied.",
    enum: ['month', 'year'],
    example: 'month',
  })
  @IsOptional()
  @IsIn(['month', 'year'])
  interval?: 'month' | 'year';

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
