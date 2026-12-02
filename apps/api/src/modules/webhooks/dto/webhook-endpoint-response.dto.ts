import { ApiProperty } from '@nestjs/swagger';
import type {
  WebhookEndpoint as WebhookEndpointShape,
  WebhookEventType,
} from '@vewport/shared-types';
import { WebhookEndpoint } from '../entities/webhook-endpoint.entity';

/**
 * Safe, redacted view of a webhook endpoint. The signing `secret` is
 * NEVER projected onto this DTO — only a 4-char `secretHint` (the last
 * four characters) so the UI can identify which secret an endpoint
 * carries without re-exposing it. The full secret is returned only by
 * {@link CreateWebhookEndpointResponseDto} (on create + rotate).
 */
export class WebhookEndpointResponseDto implements WebhookEndpointShape {
  @ApiProperty({ description: 'Endpoint id (UUID).', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id.', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({
    description: 'Destination URL events are POSTed to.',
    example: 'https://example.com/integrations/vewport',
  })
  url!: string;

  @ApiProperty({ description: 'Whether deliveries are dispatched to this endpoint.' })
  enabled!: boolean;

  @ApiProperty({
    description: 'Event kinds this endpoint is subscribed to.',
    type: [String],
  })
  eventTypes!: WebhookEventType[];

  @ApiProperty({
    description: 'Optional human-readable description.',
    nullable: true,
    example: 'Ops Slack relay',
  })
  description!: string | null;

  @ApiProperty({
    description:
      'Last 4 characters of the signing secret — a non-reversible identification hint.',
    example: 'a1b2',
  })
  secretHint!: string;

  @ApiProperty({
    description: 'ISO-8601 timestamp the endpoint was created.',
    example: '2026-05-21T09:00:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'ISO-8601 timestamp the endpoint was last updated.',
    example: '2026-05-21T09:00:00.000Z',
  })
  updatedAt!: string;

  /**
   * Derives the non-reversible `secretHint` from a plaintext secret —
   * the last 4 chars. Defensive against secrets shorter than 4 chars
   * (never the case for generated secrets, but cheap to guard).
   */
  static hintFor(secret: string): string {
    return secret.length <= 4 ? secret : secret.slice(-4);
  }

  static from(entity: WebhookEndpoint): WebhookEndpointResponseDto {
    const dto = new WebhookEndpointResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.url = entity.url;
    dto.enabled = entity.enabled;
    dto.eventTypes = entity.eventTypes ?? [];
    dto.description = entity.description ?? null;
    dto.secretHint = WebhookEndpointResponseDto.hintFor(entity.secret);
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
