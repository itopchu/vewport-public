import { ApiProperty } from '@nestjs/swagger';
import type {
  WebhookDelivery as WebhookDeliveryShape,
  WebhookDeliveryStatus,
  WebhookEventType,
} from '@vewport/shared-types';
import { WebhookDelivery } from '../entities/webhook-delivery.entity';

/**
 * Wire view of a single delivery-log row, returned by
 * `GET /v1/webhook-endpoints/:id/deliveries`. A direct, complete
 * projection of {@link WebhookDelivery} — the delivery ledger carries
 * no secret material.
 */
export class WebhookDeliveryResponseDto implements WebhookDeliveryShape {
  @ApiProperty({ description: 'Delivery id (UUID).', format: 'uuid' })
  id!: string;

  @ApiProperty({
    description: 'Id of the endpoint this delivery targeted.',
    format: 'uuid',
  })
  endpointId!: string;

  @ApiProperty({ description: 'Event kind delivered.', type: String })
  eventType!: WebhookEventType;

  @ApiProperty({
    description: 'Lifecycle status: pending, succeeded, or failed.',
    type: String,
  })
  status!: WebhookDeliveryStatus;

  @ApiProperty({
    description:
      'HTTP status of the last attempt, or null if no response was received.',
    nullable: true,
    example: 200,
  })
  responseStatus!: number | null;

  @ApiProperty({
    description: 'Number of attempts made so far.',
    example: 1,
  })
  attempts!: number;

  @ApiProperty({
    description: 'Last error message, or null on success / no failure yet.',
    nullable: true,
  })
  lastError!: string | null;

  @ApiProperty({
    description: 'ISO-8601 timestamp the delivery was enqueued.',
    example: '2026-05-21T09:00:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'ISO-8601 timestamp the delivery succeeded, or null.',
    nullable: true,
  })
  deliveredAt!: string | null;

  static from(entity: WebhookDelivery): WebhookDeliveryResponseDto {
    const dto = new WebhookDeliveryResponseDto();
    dto.id = entity.id;
    dto.endpointId = entity.endpointId;
    dto.eventType = entity.eventType;
    dto.status = entity.status;
    dto.responseStatus = entity.responseStatus;
    dto.attempts = entity.attempts;
    dto.lastError = entity.lastError;
    dto.createdAt = entity.createdAt.toISOString();
    dto.deliveredAt = entity.deliveredAt
      ? entity.deliveredAt.toISOString()
      : null;
    return dto;
  }
}
