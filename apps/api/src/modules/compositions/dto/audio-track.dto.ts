import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import type { AudioTrack } from '@vewport/shared-types';

/**
 * A composition-level background audio track. References an AUDIO media
 * asset by id; the resolver signs its URL for the player. `volume` defaults
 * to full and `loop` to true when omitted (a background bed normally
 * repeats). Validated the same way wherever a composition is created or
 * updated — see {@link CreateCompositionDto} / {@link UpdateCompositionDto}.
 */
export class AudioTrackDto implements AudioTrack {
  @ApiProperty({ description: 'Referenced AUDIO media asset id', format: 'uuid' })
  @IsUUID()
  mediaAssetId!: string;

  @ApiPropertyOptional({
    description: 'Playback volume 0..1; omitted ⇒ full',
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  volume?: number;

  @ApiPropertyOptional({ description: 'Loop the bed; omitted ⇒ true' })
  @IsOptional()
  @IsBoolean()
  loop?: boolean;
}
