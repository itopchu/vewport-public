import { ApiProperty } from '@nestjs/swagger';
import type {
  AuditAction,
  AuditLogEntry as AuditLogEntryShape,
  AuditLogMetadata,
  AuditTargetType,
} from '@vewport/shared-types';
import { AuditLogEntry } from '../entities/audit-log-entry.entity';

/**
 * Wire view of an audit-log row. Maps the TypeORM entity onto the
 * shared `AuditLogEntry` shape, normalising `createdAt` to an ISO-8601
 * string. No fields are redacted — the audit log is intentionally
 * transparent to the org owners/admins who can read it.
 */
export class AuditLogEntryResponseDto implements AuditLogEntryShape {
  @ApiProperty({ description: 'Audit row id (UUID).', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id.', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({
    description:
      'User id of the actor who performed the action, or null for system actions.',
    format: 'uuid',
    nullable: true,
    example: '3f1c2b4a-0000-0000-0000-000000000000',
  })
  actorUserId!: string | null;

  @ApiProperty({
    description:
      'Denormalised display name/email snapshot of the actor, captured at write time.',
    example: 'Jane Doe',
  })
  actorLabel!: string;

  @ApiProperty({
    description: 'The action performed.',
    enum: [
      'member_invited',
      'member_removed',
      'member_role_changed',
      'ownership_transferred',
      'api_key_created',
      'api_key_revoked',
    ],
    example: 'member_invited',
  })
  action!: AuditAction;

  @ApiProperty({
    description: 'The kind of resource the action targeted.',
    example: 'member',
  })
  targetType!: AuditTargetType;

  @ApiProperty({
    description: 'Id of the targeted resource, or null when there is no target.',
    nullable: true,
    example: 'a1b2c3d4-0000-0000-0000-000000000000',
  })
  targetId!: string | null;

  @ApiProperty({
    description:
      'Denormalised display label of the target captured at write time (e.g. the invited email, the API-key name).',
    example: 'newhire@example.com',
  })
  targetLabel!: string;

  @ApiProperty({
    description:
      'Action-specific extras (e.g. { fromRole, toRole } for a role change), or null when none apply.',
    nullable: true,
    type: 'object',
    additionalProperties: true,
    example: { fromRole: 'viewer', toRole: 'editor' },
  })
  metadata!: AuditLogMetadata | null;

  @ApiProperty({
    description: 'ISO-8601 timestamp the action was recorded.',
    example: '2026-05-21T18:15:00.000Z',
  })
  createdAt!: string;

  static from(entity: AuditLogEntry): AuditLogEntryResponseDto {
    const dto = new AuditLogEntryResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.actorUserId = entity.actorUserId;
    dto.actorLabel = entity.actorLabel;
    dto.action = entity.action;
    dto.targetType = entity.targetType;
    dto.targetId = entity.targetId;
    dto.targetLabel = entity.targetLabel;
    dto.metadata = entity.metadata ?? null;
    dto.createdAt = entity.createdAt.toISOString();
    return dto;
  }
}
