import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayUnique,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
} from 'class-validator';
import {
  API_KEY_SCOPES,
  type ApiKeyScope,
  type CreateApiKeyRequest,
} from '@vewport/shared-types';

export class CreateApiKeyDto implements CreateApiKeyRequest {
  @ApiProperty({
    description:
      'Human-readable name for this key. Shown in the dashboard next to the prefix. Max 128 chars.',
    example: 'Odoo production',
    maxLength: 128,
    minLength: 1,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 128)
  name!: string;

  @ApiPropertyOptional({
    description:
      'P3 — write/publish scopes to grant an external agent. Omit or empty for a read-only key (the default). Each must be one of the allowed scopes.',
    isArray: true,
    enum: API_KEY_SCOPES,
    example: ['media:write', 'designs:write', 'screens:publish'],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(API_KEY_SCOPES, { each: true })
  scopes?: ApiKeyScope[];
}
