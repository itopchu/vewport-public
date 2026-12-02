import { ApiProperty } from '@nestjs/swagger';
import {
  API_KEY_SCOPES,
  type ApiKey as ApiKeyShape,
  type ApiKeyScope,
} from '@vewport/shared-types';
import { ApiKey } from '../entities/api-key.entity';

/**
 * Safe, redacted view of an API key row. The `keyHash` is never projected
 * onto the wire — only the prefix is exposed.
 */
export class ApiKeyResponseDto implements ApiKeyShape {
  @ApiProperty({ description: 'API key id (UUID).', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id.', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({ description: 'Human-readable name chosen at creation time.' })
  name!: string;

  @ApiProperty({
    description: 'First 12 chars of the full key (e.g. "sc_live_Xk3f").',
    example: 'sc_live_Xk3f',
  })
  prefix!: string;

  @ApiProperty({
    description:
      'P3 — write/publish scopes this key grants an external agent. Empty array = read-only.',
    isArray: true,
    enum: API_KEY_SCOPES,
    example: [],
  })
  scopes!: ApiKeyScope[];

  @ApiProperty({
    description: 'ISO-8601 timestamp of the most recent authenticated request.',
    nullable: true,
    example: '2026-04-23T10:15:00.000Z',
  })
  lastUsedAt!: string | null;

  @ApiProperty({
    description: 'ISO-8601 timestamp of revocation, or null if the key is still active.',
    nullable: true,
    example: null,
  })
  revokedAt!: string | null;

  @ApiProperty({
    description: 'ISO-8601 timestamp when the key was created.',
    example: '2026-04-22T09:00:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'User id that created this key.',
    format: 'uuid',
  })
  createdByUserId!: string;

  static from(entity: ApiKey): ApiKeyResponseDto {
    const dto = new ApiKeyResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.name = entity.name;
    dto.prefix = entity.prefix;
    // The DB column is text[]; values are validated against API_KEY_SCOPES on
    // write, so the cast is safe.
    dto.scopes = (entity.scopes ?? []) as ApiKeyScope[];
    dto.lastUsedAt = entity.lastUsedAt ? entity.lastUsedAt.toISOString() : null;
    dto.revokedAt = entity.revokedAt ? entity.revokedAt.toISOString() : null;
    dto.createdAt = entity.createdAt.toISOString();
    dto.createdByUserId = entity.createdByUserId;
    return dto;
  }
}
