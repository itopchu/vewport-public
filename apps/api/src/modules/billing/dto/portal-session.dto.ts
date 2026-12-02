import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUrl } from 'class-validator';

export class PortalSessionDto {
  @ApiPropertyOptional({
    description: 'Where Stripe should send the customer after they close the portal',
    example: 'https://app.vewport.com/billing',
  })
  @IsOptional()
  @IsUrl({ require_tld: false })
  returnUrl?: string;
}
