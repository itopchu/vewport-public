import { ApiProperty } from '@nestjs/swagger';
import type { CreateApiKeyResponse } from '@vewport/shared-types';
import { ApiKey } from '../entities/api-key.entity';
import { ApiKeyResponseDto } from './api-key-response.dto';

/**
 * One-shot response returned from POST /v1/api-keys. Includes the full
 * plaintext key in `key`; this is the only time the full key is ever
 * exposed. Callers MUST persist it immediately.
 */
export class CreateApiKeyResponseDto
  extends ApiKeyResponseDto
  implements CreateApiKeyResponse
{
  @ApiProperty({
    description:
      'Full plaintext API key (format: sc_live_<28 chars>). Shown once — the server only persists a SHA-256 hash. Copy and store immediately.',
    example: 'sc_live_Xk3f2pQvR9tZmNbH4sA6yCw1DuL0eKjV',
  })
  key!: string;

  static fromWithKey(entity: ApiKey, plaintextKey: string): CreateApiKeyResponseDto {
    const base = ApiKeyResponseDto.from(entity);
    const dto = new CreateApiKeyResponseDto();
    dto.id = base.id;
    dto.organizationId = base.organizationId;
    dto.name = base.name;
    dto.prefix = base.prefix;
    dto.scopes = base.scopes;
    dto.lastUsedAt = base.lastUsedAt;
    dto.revokedAt = base.revokedAt;
    dto.createdAt = base.createdAt;
    dto.createdByUserId = base.createdByUserId;
    dto.key = plaintextKey;
    return dto;
  }
}
