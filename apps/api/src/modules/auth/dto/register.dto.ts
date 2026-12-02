import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

/**
 * First-touch attribution forwarded from the marketing site at signup. Every
 * field is optional (a direct visit yields an empty object) and length-bounded
 * to match `signup_attributions` + `organizations.attribution`.
 */
export class AttributionDto {
  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmSource?: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmMedium?: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmCampaign?: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmTerm?: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmContent?: string;

  @ApiPropertyOptional({ maxLength: 2048 })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  referrer?: string;

  @ApiPropertyOptional({ maxLength: 2048 })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  landingPath?: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  gclid?: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fbclid?: string;
}

export class RegisterDto {
  @ApiProperty({ description: 'Account email address', example: 'owner@example.com', maxLength: 255 })
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiProperty({
    description: 'Account password — min 12 characters, must include letter and number',
    minLength: 8,
    maxLength: 128,
    example: 'Sup3rSecretPw123',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/[A-Za-z]/, { message: 'password must contain at least one letter' })
  @Matches(/[0-9]/, { message: 'password must contain at least one number' })
  password!: string;

  @ApiPropertyOptional({ description: 'First name (defaults to email local-part if omitted)', example: 'Ada', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  firstName?: string;

  @ApiPropertyOptional({ description: 'Last name', example: 'Lovelace', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  @ApiPropertyOptional({ description: "Organization name (defaults to \"{firstName}'s Workspace\" if omitted)", example: 'Ada Labs', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  orgName?: string;

  @ApiPropertyOptional({
    description: 'First-touch marketing attribution captured on vewport.com.',
    type: AttributionDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AttributionDto)
  attribution?: AttributionDto;

  @ApiPropertyOptional({
    description:
      'Whether the user opted into product/marketing email at signup. Defaults to false (unchecked); transactional email is always sent regardless.',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  marketingConsent?: boolean;

  @ApiPropertyOptional({
    description: 'Referral code from an existing workspace, if the signup came via a referral link.',
    maxLength: 16,
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  referralCode?: string;
}
