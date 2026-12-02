import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import {
  SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
  WebhookEventType,
  type CreateWebhookEndpointRequest,
} from '@vewport/shared-types';
import { IsPublicUrl } from '../../../common/validators/is-public-url.validator';

/**
 * Request body for `POST /v1/webhook-endpoints`.
 *
 * `url` is validated to be an `http(s)://` address (the delivery worker
 * only ever speaks HTTP) AND a PUBLIC host — the delivery worker fetches
 * this URL server-side, so a private/loopback/metadata target would be an
 * SSRF vector. `eventTypes` is constrained to the subscribable subset of
 * {@link WebhookEventType} — `PING` is excluded because it is a test-only
 * event, never subscribable.
 */
export class CreateWebhookEndpointDto implements CreateWebhookEndpointRequest {
  @ApiProperty({
    description:
      'Destination URL that Vewport will POST signed events to. Must be a public http(s) address — private, loopback, link-local, and metadata hosts are rejected.',
    example: 'https://example.com/integrations/vewport',
    maxLength: 2048,
  })
  @IsString()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'url must be a valid http(s) URL' },
  )
  @IsPublicUrl()
  @MaxLength(2048)
  url!: string;

  @ApiProperty({
    description:
      'Event kinds this endpoint subscribes to. Must be a non-empty, unique subset of the subscribable event types.',
    enum: SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
    isArray: true,
    example: [WebhookEventType.SCREEN_OFFLINE, WebhookEventType.SCREEN_ONLINE],
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @ArrayMaxSize(SUBSCRIBABLE_WEBHOOK_EVENT_TYPES.length)
  @IsEnum(WebhookEventType, { each: true })
  eventTypes!: WebhookEventType[];

  @ApiPropertyOptional({
    description: 'Optional human-readable description of this endpoint.',
    example: 'Ops Slack relay',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({
    description: 'Whether the endpoint is enabled. Defaults to true.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
