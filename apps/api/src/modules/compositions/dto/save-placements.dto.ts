import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_PLACEMENTS_PER_COMPOSITION } from '@vewport/shared-types';
import { PlacementDto } from './placement.dto';

/**
 * Atomic write of the full placements array, with optimistic
 * concurrency. Mirrors `SaveCanvasDto` for designs: the server rejects
 * with 409 if `compositions.current_version` has advanced past
 * `expectedVersion`, returning the latest placements for a merge.
 *
 * Placement-id uniqueness within the array is enforced in the service
 * (class-validator can't express it cleanly) and surfaces as a 422.
 */
export class SavePlacementsDto {
  @ApiProperty({
    description: 'Full placements array (replaces existing). Bounded.',
    type: [PlacementDto],
    maxItems: MAX_PLACEMENTS_PER_COMPOSITION,
  })
  @IsArray()
  @ArrayMaxSize(MAX_PLACEMENTS_PER_COMPOSITION)
  @ValidateNested({ each: true })
  @Type(() => PlacementDto)
  placements!: PlacementDto[];

  @ApiProperty({
    description:
      'Version the client is editing against. Server rejects with 409 if compositions.current_version has advanced past this.',
    minimum: 1,
    example: 3,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
