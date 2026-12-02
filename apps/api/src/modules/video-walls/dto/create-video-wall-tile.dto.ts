import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import type { CreateVideoWallTileRequest } from '@vewport/shared-types';

/**
 * Request body for `POST /v1/video-walls/:wallId/tiles` (Phase 2, video-wall
 * "full fork").
 *
 * Encodes the "add tile asks ONLY for a name + ratio" contract: everything
 * else — the slug, the on-canvas `viewport`, the native resolution, and the
 * pairing identity — is derived by the service or established during a later
 * setup phase. The aspect ratio is supplied as a reduced numerator/denominator
 * (`aspectW`/`aspectH`); when omitted it defaults to 16:9. The native
 * resolution the auto-tiler uses is derived from this ratio normalized to a
 * 1920-wide panel, so a 16:9 tile can't be stretched to 4:3 by accident.
 */
export class CreateVideoWallTileDto implements CreateVideoWallTileRequest {
  @ApiProperty({
    description: 'Human-readable tile name',
    example: 'Tile 1',
    minLength: 1,
    maxLength: 120,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 120)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  @ApiPropertyOptional({
    description: 'Aspect-ratio numerator — omitted defaults to 16',
    example: 16,
    minimum: 1,
    maximum: 10000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  aspectW?: number;

  @ApiPropertyOptional({
    description: 'Aspect-ratio denominator — omitted defaults to 9',
    example: 9,
    minimum: 1,
    maximum: 10000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  aspectH?: number;
}
