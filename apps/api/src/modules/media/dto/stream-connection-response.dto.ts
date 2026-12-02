import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StreamAuthType, type StreamConnection } from '@vewport/shared-types';
import type { StreamConnection as StreamConnectionEntity } from '../entities/stream-connection.entity';

/**
 * Dashboard-facing serialization of a {@link StreamConnectionEntity}.
 *
 * SECURITY (compile-time guarantee): this DTO `implements StreamConnection`,
 * which has NO `secret` / `secretCiphertext` field — so TypeScript forbids
 * adding one here, and `from()` only ever copies the boolean `hasSecret` +
 * the masked `secretHint`. The raw secret can NEVER leak through this shape.
 */
export class StreamConnectionResponseDto implements StreamConnection {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty({ format: 'uuid' }) mediaAssetId!: string;
  @ApiProperty({ enum: StreamAuthType }) authType!: StreamAuthType;
  @ApiPropertyOptional({ nullable: true }) username!: string | null;
  @ApiPropertyOptional({ nullable: true }) headerName!: string | null;
  @ApiPropertyOptional({ nullable: true }) refreshEndpoint!: string | null;
  @ApiProperty({ description: 'Whether an encrypted secret is stored.' })
  hasSecret!: boolean;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Non-reversible preview of the secret (last 4 chars or ••••).',
  })
  secretHint!: string | null;
  @ApiProperty({ format: 'uuid' }) createdByUserId!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;

  /**
   * Serialize an entity → DTO. Deliberately reads ONLY non-secret columns
   * plus the derived `hasSecret` / `secretHint`. The `secret_ciphertext`
   * column is never touched here.
   */
  static from(entity: StreamConnectionEntity): StreamConnectionResponseDto {
    const dto = new StreamConnectionResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.mediaAssetId = entity.mediaAssetId;
    dto.authType = entity.authType;
    dto.username = entity.username ?? null;
    dto.headerName = entity.headerName ?? null;
    dto.refreshEndpoint = entity.refreshEndpoint ?? null;
    dto.hasSecret = entity.secretCiphertext !== null && entity.secretCiphertext.length > 0;
    dto.secretHint = entity.secretHint ?? null;
    dto.createdByUserId = entity.createdByUserId;
    dto.createdAt =
      entity.createdAt instanceof Date
        ? entity.createdAt.toISOString()
        : String(entity.createdAt);
    dto.updatedAt =
      entity.updatedAt instanceof Date
        ? entity.updatedAt.toISOString()
        : String(entity.updatedAt);
    return dto;
  }
}
