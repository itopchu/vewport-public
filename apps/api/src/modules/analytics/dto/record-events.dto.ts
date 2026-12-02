import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type { PlayEventEndedReason } from '@vewport/shared-types';

const ENDED_REASONS: readonly PlayEventEndedReason[] = [
  'completed',
  'skipped',
  'error',
  'replaced',
  'screen_offline',
];

/**
 * One event inside `RecordEventsDto.events`. `organizationId` is intentionally
 * absent — the server reads it from the authenticated screen token, not from
 * the body, so a compromised player cannot fabricate cross-tenant rows.
 */
export class PlayEventInputDto {
  @ApiProperty({
    description: 'Screen the event happened on. Must match the token-bound screen.',
    format: 'uuid',
  })
  @IsUUID()
  screenId!: string;

  @ApiProperty({ required: false, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  designId?: string | null;

  @ApiProperty({ required: false, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  playlistId?: string | null;

  @ApiProperty({ required: false, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  playlistItemId?: string | null;

  @ApiProperty({ description: 'ISO-8601 timestamp when the content started.' })
  @IsISO8601()
  startedAt!: string;

  @ApiProperty({
    description: 'Elapsed render duration in seconds.',
    minimum: 0,
    maximum: 86400,
  })
  @IsInt()
  @Min(0)
  @Max(86400)
  durationSeconds!: number;

  @ApiProperty({ enum: ENDED_REASONS })
  @IsIn(ENDED_REASONS as PlayEventEndedReason[])
  endedReason!: PlayEventEndedReason;
}

/**
 * Bulk-insert payload for `POST /v1/analytics/events`. Capped at 500 events
 * per request to keep the insert transaction bounded; the player batches in
 * groups of 100, so 500 is a generous safety ceiling.
 */
export class RecordEventsDto {
  @ApiProperty({
    type: [PlayEventInputDto],
    description: 'Batch of play-events. Capped at 500 per request.',
    maxItems: 500,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PlayEventInputDto)
  events!: PlayEventInputDto[];
}
