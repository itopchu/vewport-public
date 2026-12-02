import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { AudioTrackDto } from './audio-track.dto';

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Update composition metadata. Canvas dimensions are intentionally
 * immutable after creation (placements use absolute coordinates;
 * resizing would require reflow logic that is out of Phase 1 scope) —
 * mirrors Design, whose update DTO also omits width/height.
 *
 * `backgroundColor` accepts `null` to explicitly clear it back to the
 * default; omitting the field leaves it unchanged.
 */
export class UpdateCompositionDto {
  @ApiPropertyOptional({ description: 'New name', minLength: 1, maxLength: 255 })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name?: string;

  @ApiPropertyOptional({
    description: 'Description (send null to clear)',
    maxLength: 2000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    description: 'Background colour hex (#rgb / #rrggbb / #rrggbbaa); null clears it',
    nullable: true,
  })
  @IsOptional()
  @Matches(HEX_COLOR, {
    message: 'backgroundColor must be a hex colour (#rgb, #rrggbb or #rrggbbaa)',
  })
  backgroundColor?: string | null;

  @ApiPropertyOptional({
    description:
      'Background audio track (references an AUDIO media asset). Send null to clear it; omit to leave unchanged.',
    type: AudioTrackDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AudioTrackDto)
  audioTrack?: AudioTrackDto | null;
}
