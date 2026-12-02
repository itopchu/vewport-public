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
import { PlacementDto } from '../../compositions/dto/placement.dto';

/**
 * Body shape for `PUT /admin/compositions/:id/placements` — the platform-admin
 * placements write. Mirrors the tenant {@link SavePlacementsDto} exactly (same
 * bounded placements array + `expectedVersion` optimistic-concurrency token) so
 * the admin write path can reuse the tenant `CompositionsService.savePlacements`
 * and keep the version check (409 on mismatch) + the live-binding screen
 * fan-out intact. Reuses the tenant `PlacementDto` so the nested validation is
 * identical.
 */
export class AdminSaveCompositionPlacementsDto {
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
      'Version the admin client is editing against. Server rejects with 409 if compositions.current_version has advanced past this.',
    minimum: 1,
    example: 3,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
