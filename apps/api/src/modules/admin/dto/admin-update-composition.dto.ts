import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import { AudioTrackDto } from '../../compositions/dto/audio-track.dto';

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Body shape for `PATCH /admin/compositions/:id` — the platform-admin
 * composition metadata update. A thin subset of the tenant
 * {@link UpdateCompositionDto}: only the fields the admin composition editor
 * exposes (name / background colour / audio track). `description` is left out
 * of the admin surface, and — crucially — canvas dimensions + `isAuto` are
 * NOT here (dimensions are immutable post-create; `isAuto` is agent-only and
 * read-only). `backgroundColor` / `audioTrack` accept `null` to clear; omitting
 * a field leaves it unchanged.
 */
export class AdminUpdateCompositionDto {
  @ApiPropertyOptional({ description: 'New name', minLength: 1, maxLength: 255 })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name?: string;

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
