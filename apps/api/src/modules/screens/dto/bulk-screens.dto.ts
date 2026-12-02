import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsUUID,
  ValidateIf,
} from 'class-validator';
import { BULK_ACTION_MAX_IDS, ScreenBulkAction } from '@vewport/shared-types';

/**
 * Body for `POST /v1/screens/bulk`. Applies a single {@link ScreenBulkAction}
 * to every id in `ids`, fanning out over the matching single-item
 * `ScreensService` method. `playlistId` is required only for the
 * `assign-playlist` action and ignored otherwise.
 */
export class BulkScreensDto {
  @ApiProperty({
    description: 'Screen UUIDs to act on',
    type: [String],
    format: 'uuid',
    minItems: 1,
    maxItems: BULK_ACTION_MAX_IDS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BULK_ACTION_MAX_IDS)
  @IsUUID('4', { each: true })
  ids!: string[];

  @ApiProperty({
    description: 'Bulk action to apply to every id',
    enum: ScreenBulkAction,
    example: ScreenBulkAction.FORCE_REFRESH,
  })
  @IsEnum(ScreenBulkAction)
  action!: ScreenBulkAction;

  @ApiPropertyOptional({
    description:
      'Target playlist UUID — required when action is `assign-playlist`. ' +
      'Pass `null` to clear the assignment. Ignored for other actions.',
    format: 'uuid',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf(
    (object: BulkScreensDto, value: unknown) =>
      object.action === ScreenBulkAction.ASSIGN_PLAYLIST &&
      value !== null &&
      value !== undefined,
  )
  @IsUUID('4')
  playlistId?: string | null;
}
