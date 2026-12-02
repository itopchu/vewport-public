import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  NOTIFICATION_RULE_MAX_CHANNELS,
  NOTIFICATION_RULE_MAX_DESCRIPTION,
  NotificationRuleKind,
} from '@vewport/shared-types';
import { NotificationChannelDto } from './notification-channel.dto';
import { NotificationConditionsDto } from './notification-conditions.dto';

/**
 * Body for `POST /v1/notification-rules`.
 *
 * Per-kind coherence of `conditions` (that `SCREEN_OFFLINE` carries
 * `minutes`, `STORAGE_THRESHOLD` carries `percent`, etc.) is enforced
 * in `NotificationRulesService` — see {@link NotificationConditionsDto}.
 */
export class CreateNotificationRuleDto {
  @ApiProperty({
    description: 'The operational condition this rule watches.',
    enum: NotificationRuleKind,
    example: NotificationRuleKind.SCREEN_OFFLINE,
  })
  @IsEnum(NotificationRuleKind)
  kind!: NotificationRuleKind;

  @ApiPropertyOptional({
    description: 'Whether the scheduler evaluates this rule. Defaults to true.',
    example: true,
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({
    description:
      'Kind-specific condition payload. SCREEN_OFFLINE → { minutes }, ' +
      'STORAGE_THRESHOLD → { percent }, PAIRING_CODE_EXPIRED → {}.',
    type: NotificationConditionsDto,
  })
  @IsObject()
  @ValidateNested()
  @Type(() => NotificationConditionsDto)
  conditions!: NotificationConditionsDto;

  @ApiProperty({
    description:
      'Delivery channels. At least one; email-only in this release.',
    type: [NotificationChannelDto],
    minItems: 1,
    maxItems: NOTIFICATION_RULE_MAX_CHANNELS,
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'At least one channel is required' })
  @ArrayMaxSize(NOTIFICATION_RULE_MAX_CHANNELS, {
    message:
      'A rule may have at most ' +
      String(NOTIFICATION_RULE_MAX_CHANNELS) +
      ' channels',
  })
  @ValidateNested({ each: true })
  @Type(() => NotificationChannelDto)
  channels!: NotificationChannelDto[];

  @ApiPropertyOptional({
    description:
      'Free-text note about this rule — what it is for, who owns it. ' +
      'Capped at ' +
      String(NOTIFICATION_RULE_MAX_DESCRIPTION) +
      ' characters.',
    example: 'Bakery storefront — head office only.',
    maxLength: NOTIFICATION_RULE_MAX_DESCRIPTION,
  })
  @IsOptional()
  @IsString()
  @MaxLength(NOTIFICATION_RULE_MAX_DESCRIPTION, {
    message:
      'Description may be at most ' +
      String(NOTIFICATION_RULE_MAX_DESCRIPTION) +
      ' characters',
  })
  description?: string;
}
