import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  Min,
  ValidateNested,
} from 'class-validator';
import type {
  UpdateVideoWallTileRequest,
  VideoWallPhysical,
  VideoWallRect,
} from '@vewport/shared-types';
import { VideoWallPhysicalDto, VideoWallRectDto } from './video-wall-parts.dto';
import { CreateVideoWallTileDto } from './create-video-wall-tile.dto';

/**
 * Request body for `PATCH /v1/video-walls/:wallId/tiles/:tileId` (Phase 2).
 *
 * A `PartialType` of {@link CreateVideoWallTileDto} (so `name` / `aspectW` /
 * `aspectH` are optional and keep their validation), extended with the
 * fields only an update can set: the on-canvas `viewport` rectangle, the
 * bezel `physical` metadata (null clears it), the display `positionIndex`,
 * and the operator `enabled` switch. Only the supplied fields are changed.
 * Changing `aspectW`/`aspectH` recomputes the tile's native resolution in the
 * service; `organizationId` / `videoWallId` can NEVER be patched.
 */
export class UpdateVideoWallTileDto
  extends PartialType(CreateVideoWallTileDto)
  implements UpdateVideoWallTileRequest
{
  @ApiPropertyOptional({
    description: 'Replacement viewport rectangle (the slice of the wall canvas this tile renders)',
    type: VideoWallRectDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => VideoWallRectDto)
  viewport?: VideoWallRect;

  @ApiPropertyOptional({
    description: 'Replacement bezel/physical metadata, or null to clear it',
    type: VideoWallPhysicalDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => VideoWallPhysicalDto)
  physical?: VideoWallPhysical | null;

  @ApiPropertyOptional({
    description: 'New display/order index within the wall',
    minimum: 0,
    example: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  positionIndex?: number;

  @ApiPropertyOptional({
    description: 'Operator on/off switch — a disabled tile is retained but inactive',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
