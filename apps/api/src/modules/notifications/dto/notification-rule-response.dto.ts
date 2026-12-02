import { ApiProperty } from '@nestjs/swagger';
import type {
  NotificationChannel,
  NotificationRule as NotificationRuleShape,
  NotificationRuleConditions,
  NotificationRuleKind,
} from '@vewport/shared-types';
import { NotificationRule } from '../entities/notification-rule.entity';

/**
 * Wire view of a notification rule. Maps the TypeORM entity onto the
 * shared `NotificationRule` shape, normalising the timestamps to
 * ISO-8601 strings. No fields are redacted — a rule's channels are
 * intentionally visible to the org owners/admins who manage them.
 */
export class NotificationRuleResponseDto implements NotificationRuleShape {
  @ApiProperty({ description: 'Rule id (UUID).', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id.', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({
    description: 'The operational condition the rule watches.',
    enum: ['screen_offline', 'storage_threshold', 'pairing_code_expired'],
    example: 'screen_offline',
  })
  kind!: NotificationRuleKind;

  @ApiProperty({
    description: 'Whether the scheduler currently evaluates this rule.',
    example: true,
  })
  enabled!: boolean;

  @ApiProperty({
    description:
      'Kind-specific condition payload (e.g. { minutes: 15 } or { percent: 90 }).',
    type: 'object',
    additionalProperties: true,
    example: { minutes: 15 },
  })
  conditions!: NotificationRuleConditions;

  @ApiProperty({
    description: 'Delivery channels — email descriptors in this release.',
    type: 'array',
    items: {
      type: 'object',
      properties: {
        type: { type: 'string', example: 'email' },
        address: { type: 'string', example: 'ops@example.com' },
      },
    },
    example: [{ type: 'email', address: 'ops@example.com' }],
  })
  channels!: NotificationChannel[];

  @ApiProperty({
    description:
      'Optional free-text note about this rule. Capped at 1000 chars; ' +
      '`null` when blank.',
    nullable: true,
    example: 'Bakery storefront — head office only.',
  })
  description!: string | null;

  @ApiProperty({
    description: 'ISO-8601 timestamp the rule was created.',
    example: '2026-05-21T18:15:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'ISO-8601 timestamp the rule was last updated.',
    example: '2026-05-21T18:15:00.000Z',
  })
  updatedAt!: string;

  static from(entity: NotificationRule): NotificationRuleResponseDto {
    const dto = new NotificationRuleResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.kind = entity.kind;
    dto.enabled = entity.enabled;
    dto.conditions = entity.conditions;
    dto.channels = entity.channels;
    // Pre-migration rows are NULL; surface as null verbatim so the
    // client UI can show its "no description" placeholder rather than
    // an empty string that looks like a deliberate blank line.
    dto.description = entity.description ?? null;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
