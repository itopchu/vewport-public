import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { WebhookEventType } from '@vewport/shared-types';

/**
 * Body for `POST /v1/webhook-endpoints/:id/test`.
 *
 * Empty body is the legacy behaviour — the service delivers the
 * synthetic `ping` event. Passing an explicit `eventType` lets the
 * user preview ANY event kind on this endpoint (so an integrator
 * can verify their `screen.offline` handler without waiting for a
 * real screen to drop). The sample payload for non-`ping` types is
 * built by the service from a shared catalog.
 */
export class SendWebhookTestDto {
  @ApiPropertyOptional({
    description:
      'The event kind to deliver. When omitted, the synthetic `ping` event is sent.',
    enum: WebhookEventType,
    enumName: 'WebhookEventType',
    example: WebhookEventType.PING,
  })
  @IsOptional()
  @IsEnum(WebhookEventType)
  eventType?: WebhookEventType;
}
