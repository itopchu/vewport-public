import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/** Per-category on/off toggles (keys are the EmailPreferenceCategory values). */
export class EmailCategoriesDto {
  @ApiPropertyOptional({ description: 'Product news, feature education, tips.' })
  @IsOptional()
  @IsBoolean()
  product?: boolean;

  @ApiPropertyOptional({ description: 'Onboarding / activation nudges + re-engagement.' })
  @IsOptional()
  @IsBoolean()
  lifecycle?: boolean;

  @ApiPropertyOptional({ description: 'Referral-program messages.' })
  @IsOptional()
  @IsBoolean()
  referral?: boolean;
}

export class UpdateEmailPreferencesDto {
  @ApiPropertyOptional({ type: EmailCategoriesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => EmailCategoriesDto)
  categories?: EmailCategoriesDto;

  @ApiPropertyOptional({
    description: 'Pause all product email for this many days (1–90), or 0 to clear a pause.',
    minimum: 0,
    maximum: 90,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(90)
  pauseDays?: number;

  @ApiPropertyOptional({ description: 'Hard unsubscribe from all marketing email.' })
  @IsOptional()
  @IsBoolean()
  unsubscribeAll?: boolean;
}
