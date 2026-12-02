import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsUUID,
} from 'class-validator';

/** Upper bound on a single reorder payload — far above any real playlist size,
 *  so an unbounded array can't be used to force a huge validation/diff pass. */
const REORDER_MAX_ITEMS = 1000;

export class ReorderPlaylistItemsDto {
  @ApiProperty({
    description:
      'New order of item ids. Must include every current item exactly once.',
    type: [String],
    maxItems: REORDER_MAX_ITEMS,
    example: ['9a…', 'fb…', '2e…'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(REORDER_MAX_ITEMS)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  itemIds!: string[];
}
