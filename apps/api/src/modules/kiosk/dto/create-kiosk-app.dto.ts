import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsHexColor,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  KioskAppSource,
  type KioskThemeDensity,
} from '@vewport/shared-types';

/**
 * Operator-declared hardware capabilities a Kiosk App expects (advisory). Each
 * key is optional and absent reads as `false`. Mirrors {@link ScreenCapabilities}.
 */
export class ScreenCapabilitiesDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() touch?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() printer?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() paymentTerminal?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() scanner?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() nfc?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() cashDrawer?: boolean;
}

/**
 * Brand/content customization for a templated kiosk app. Mirrors the
 * {@link KioskTheme} shared-type. Colors are validated as hex (first-party
 * brand data, not component tokens).
 */
export class KioskThemeDto {
  @ApiPropertyOptional({ nullable: true, description: 'Brand logo URL.' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  logoUrl?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Primary accent (hex).' })
  @IsOptional()
  @IsHexColor()
  primaryColor?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Secondary accent (hex).' })
  @IsOptional()
  @IsHexColor()
  accentColor?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Curated font-family key.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  fontFamily?: string | null;

  @ApiPropertyOptional({ enum: ['comfortable', 'compact'], default: 'comfortable' })
  @IsOptional()
  @IsIn(['comfortable', 'compact'])
  density?: KioskThemeDensity;

  @ApiPropertyOptional({ type: [String], description: 'Offered locales (BCP-47); first is default.' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  locales?: string[];

  @ApiPropertyOptional({ nullable: true, description: 'Welcome/idle headline.' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  welcomeHeadline?: string | null;

  @ApiPropertyOptional({ description: 'Per-slot label overrides.' })
  @IsOptional()
  @IsObject()
  labels?: Record<string, string>;
}

/**
 * Body for `POST /v1/kiosk/apps`. Creates an interactive Kiosk App. Source-
 * specific requirements (url→appUrl, hosted→hostedKey, design→designId,
 * template→templateId) are enforced server-side in the service.
 */
export class CreateKioskAppDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ enum: KioskAppSource })
  @IsEnum(KioskAppSource)
  source!: KioskAppSource;

  @ApiPropertyOptional({
    description: 'External URL (source=url) or hosted bundle entrypoint URL.',
    maxLength: 2048,
  })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(2048)
  appUrl?: string;

  @ApiPropertyOptional({ description: 'Storage key of the uploaded HTML bundle (source=hosted).' })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  hostedKey?: string;

  @ApiPropertyOptional({ description: 'Built-in design backing the app (source=design).', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  designId?: string;

  @ApiPropertyOptional({ description: 'First-party kiosk template id (source=template).', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  templateId?: string;

  @ApiPropertyOptional({ type: KioskThemeDto, description: 'Brand/content theme (source=template).' })
  @IsOptional()
  @ValidateNested()
  @Type(() => KioskThemeDto)
  theme?: KioskThemeDto;

  @ApiPropertyOptional({ default: true, description: 'Pass input through + enable the bridge.' })
  @IsOptional()
  @IsBoolean()
  interactive?: boolean;

  @ApiPropertyOptional({ default: false, description: 'Allow form submission inside the embedded app.' })
  @IsOptional()
  @IsBoolean()
  allowForms?: boolean;

  @ApiPropertyOptional({ type: ScreenCapabilitiesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ScreenCapabilitiesDto)
  requiredCapabilities?: ScreenCapabilitiesDto;

  @ApiPropertyOptional({ description: 'Catalog the app sells from.', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  catalogId?: string;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 86400,
    default: 60,
    description: 'Seconds of no interaction before reverting to attract/idle. 0 = never.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(86400)
  idleTimeoutSec?: number;
}
