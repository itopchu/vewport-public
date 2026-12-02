import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import { StreamAuthType, StreamProtocol } from '@vewport/shared-types';
import { IsPublicUrl } from '../../../common/validators/is-public-url.validator';

/**
 * Body for `PATCH /v1/media/streams/:id`. Every field is optional — only
 * supplied fields change.
 *
 * SECRET semantics (the only subtle part):
 *   - `secret` ABSENT  → keep the existing encrypted secret untouched.
 *   - `secret` === ''  → CLEAR the secret (drop the ciphertext + hint).
 *   - `secret` non-empty → re-encrypt + store the new value.
 *
 * The empty-string sentinel is why `secret` is typed as `string` (not
 * optional-only): the controller must distinguish "field absent" (keep)
 * from "field present and empty" (clear). class-validator's
 * `skipMissingProperties` on a PATCH leaves an absent field `undefined`,
 * so the service branches on `dto.secret === undefined` vs `=== ''`.
 */
export class UpdateStreamDto {
  @ApiPropertyOptional({
    description: 'External stream URL (http/https).',
    maxLength: 2048,
  })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(2048)
  url?: string;

  @ApiPropertyOptional({
    description: 'Stream transport protocol (browser-native only in v1).',
    enum: StreamProtocol,
  })
  @IsOptional()
  @IsEnum(StreamProtocol)
  protocol?: StreamProtocol;

  @ApiPropertyOptional({ description: 'Display name', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ description: 'Tag array', type: [String], maxItems: 32 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  tags?: string[];

  @ApiPropertyOptional({ description: 'Authentication method', enum: StreamAuthType })
  @IsOptional()
  @IsEnum(StreamAuthType)
  authType?: StreamAuthType;

  @ApiPropertyOptional({ description: 'Basic-auth username', maxLength: 256 })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  username?: string;

  @ApiPropertyOptional({ description: 'Custom header name', maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  headerName?: string;

  @ApiPropertyOptional({ description: 'Signed-URL refresh endpoint', maxLength: 2048 })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @IsPublicUrl()
  @MaxLength(2048)
  refreshEndpoint?: string;

  @ApiPropertyOptional({
    description:
      'WRITE-ONLY auth secret. Absent ⇒ keep existing; empty string ⇒ clear; non-empty ⇒ replace. Never returned.',
    maxLength: 4096,
    writeOnly: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  secret?: string;
}
