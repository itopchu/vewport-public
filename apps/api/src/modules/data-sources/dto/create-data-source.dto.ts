import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DataSourceAuthType, type DataSourceKind } from '@vewport/shared-types';
import { IsPublicUrl } from '../../../common/validators/is-public-url.validator';

export class DataSourceFieldDto {
  @ApiProperty({ description: 'Source object key (JSON).' })
  @IsString()
  @MaxLength(128)
  field!: string;

  @ApiPropertyOptional({ description: 'Column header to display.' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  label?: string;
}

/**
 * Body for `POST /v1/data-sources`. Creates a saved (optionally authenticated)
 * data source. The `secret` is WRITE-ONLY — it is encrypted at rest and never
 * returned. `authType=none` ignores `authHeaderName`/`secret`.
 */
export class CreateDataSourceDto {
  @ApiProperty({ maxLength: 255 })
  @IsString()
  @MaxLength(255)
  name!: string;

  @ApiProperty({ enum: ['sheet', 'csv', 'json'] })
  @IsEnum({ sheet: 'sheet', csv: 'csv', json: 'json' } as Record<string, DataSourceKind>)
  kind!: DataSourceKind;

  @ApiProperty({ maxLength: 2048 })
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(2048)
  @IsPublicUrl()
  url!: string;

  @ApiPropertyOptional({ description: 'JSON only — dot-path to the row array.' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  rowsPath?: string;

  @ApiPropertyOptional({ type: [DataSourceFieldDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DataSourceFieldDto)
  fields?: DataSourceFieldDto[];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  hasHeader?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 1000, default: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  maxRows?: number;

  @ApiPropertyOptional({ enum: DataSourceAuthType, default: DataSourceAuthType.NONE })
  @IsOptional()
  @IsEnum(DataSourceAuthType)
  authType?: DataSourceAuthType;

  @ApiPropertyOptional({ description: 'Custom header name when authType=header.' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  authHeaderName?: string;

  @ApiPropertyOptional({
    description: 'Write-only secret (bearer token / header value). Never returned.',
    maxLength: 4096,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  secret?: string;
}
