import { ApiPropertyOptional } from '@nestjs/swagger';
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
  ValidateIf,
} from 'class-validator';
import {
  SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
  WebhookEventType,
  type UpdateWebhookEndpointRequest,
} from '@vewport/shared-types';
import { IsPublicUrl } from '../../../common/validators/is-public-url.validator';

/**
 * Request body for `PATCH /v1/webhook-endpoints/:id`.
 *
 * Every field is optional — omitted fields are left unchanged. This is
 * NOT a `PartialType(CreateWebhookEndpointDto)` because `description`
 * here is explicitly nullable (passing `null` clears it), which a
 * straight `PartialType` cannot express.
 */
export class UpdateWebhookEndpointDto implements UpdateWebhookEndpointRequest {
  @ApiPropertyOptional({
    description:
      'New destination URL. Must be a public http(s) address — private, loopback, link-local, and metadata hosts are rejected.',
    example: 'https://example.com/integrations/vewport',
    maxLength: 2048,
  })
  @IsOptional()
  @IsString()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'url must be a valid http(s) URL' },
  )
  @IsPublicUrl()
  @MaxLength(2048)
  url?: string;

  @ApiPropertyOptional({
    description:
      'New set of subscribed event kinds. Must be a non-empty, unique subset of the subscribable event types.',
    enum: SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
    isArray: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @ArrayMaxSize(SUBSCRIBABLE_WEBHOOK_EVENT_TYPES.length)
  @IsEnum(WebhookEventType, { each: true })
  eventTypes?: WebhookEventType[];

  @ApiPropertyOptional({
    description:
      'New description, or null to clear it. Omit the field entirely to leave it unchanged.',
    nullable: true,
    maxLength: 500,
  })
  @IsOptional()
  // Allow an explicit null (clears the field); validate as a string only
  // when a non-null value is supplied.
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({
    description: 'Whether the endpoint is enabled.',
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
