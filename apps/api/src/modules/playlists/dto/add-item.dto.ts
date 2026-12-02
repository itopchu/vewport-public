import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { TransitionConfigDto } from './transition.dto';
import { PlaylistItemAdvanceDto } from './advance.dto';

export class AddPlaylistItemDto {
  @ApiPropertyOptional({
    description:
      'Composition to append to the playlist. Preferred since Phase 3. ' +
      'Provide exactly one of compositionId / designId.',
  })
  @IsOptional()
  @IsUUID()
  compositionId?: string;

  @ApiPropertyOptional({
    description:
      'Legacy: Design to append; the server auto-wraps it in a single-' +
      'placement composition. Provide exactly one of compositionId / designId / mediaId.',
  })
  @IsOptional()
  @IsUUID()
  designId?: string;

  @ApiPropertyOptional({
    description:
      'P3: a media asset (e.g. a generated image) to append; the server ' +
      'auto-wraps it full-bleed in a single-placement composition. Provide ' +
      'exactly one of compositionId / designId / mediaId.',
  })
  @IsOptional()
  @IsUUID()
  mediaId?: string;

  @ApiPropertyOptional({
    description:
      "Per-item duration override (seconds). Null falls back to the playlist's default duration. " +
      'Max is 90 days (7776000 s) — matches the operator UI cap.',
    minimum: 1,
    maximum: 7_776_000,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7_776_000)
  durationSecondsOverride?: number;

  @ApiPropertyOptional({ type: TransitionConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TransitionConfigDto)
  transitionOverride?: TransitionConfigDto;

  @ApiPropertyOptional({
    description:
      'Advance policy for this item. Explicit null (or omitted) ⇒ legacy ' +
      'duration behaviour. See PlaylistItemAdvance.',
    type: PlaylistItemAdvanceDto,
    nullable: true,
  })
  @ValidateIf(
    (_o, value: unknown) => value !== null && value !== undefined,
  )
  @ValidateNested()
  @Type(() => PlaylistItemAdvanceDto)
  advance?: PlaylistItemAdvanceDto | null;
}
