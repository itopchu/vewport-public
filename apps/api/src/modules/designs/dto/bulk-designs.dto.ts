import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsUUID,
} from 'class-validator';
import { BULK_ACTION_MAX_IDS, DesignBulkAction } from '@vewport/shared-types';

/**
 * Body for `POST /v1/designs/bulk`. Applies a single {@link DesignBulkAction}
 * to every id in `ids`, fanning out over the matching single-item
 * `DesignsService` method.
 */
export class BulkDesignsDto {
  @ApiProperty({
    description: 'Design UUIDs to act on',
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
    enum: DesignBulkAction,
    example: DesignBulkAction.DELETE,
  })
  @IsEnum(DesignBulkAction)
  action!: DesignBulkAction;
}
