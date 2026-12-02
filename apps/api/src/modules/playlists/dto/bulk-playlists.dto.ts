import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsUUID,
} from 'class-validator';
import { BULK_ACTION_MAX_IDS, PlaylistBulkAction } from '@vewport/shared-types';

/**
 * Body for `POST /v1/playlists/bulk`. Applies a single
 * {@link PlaylistBulkAction} to every id in `ids`, fanning out over the
 * matching single-item `PlaylistsService` method.
 */
export class BulkPlaylistsDto {
  @ApiProperty({
    description: 'Playlist UUIDs to act on',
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
    enum: PlaylistBulkAction,
    example: PlaylistBulkAction.DELETE,
  })
  @IsEnum(PlaylistBulkAction)
  action!: PlaylistBulkAction;
}
