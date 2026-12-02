import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { TransitionConfigDto } from './transition.dto';
import { PlaylistItemAdvanceDto } from './advance.dto';

export class UpdatePlaylistItemDto {
  @ApiPropertyOptional({
    description:
      'Per-item duration override (seconds). Explicit null clears the override; undefined leaves it unchanged. ' +
      'Max is 90 days (7776000 s) — the same cap the operator UI offers via its day-unit picker.',
    minimum: 1,
    maximum: 7_776_000,
    nullable: true,
  })
  @ValidateIf(
    (_o, value: unknown) => value !== null && value !== undefined,
  )
  @IsInt()
  @Min(1)
  @Max(7_776_000)
  durationSecondsOverride?: number | null;

  @ApiPropertyOptional({
    description:
      'Per-item transition override. Explicit null clears the override; undefined leaves it unchanged.',
    type: TransitionConfigDto,
    nullable: true,
  })
  @ValidateIf(
    (_o, value: unknown) => value !== null && value !== undefined,
  )
  @ValidateNested()
  @Type(() => TransitionConfigDto)
  transitionOverride?: TransitionConfigDto | null;

  @ApiPropertyOptional({
    description:
      'Per-item advance policy. Explicit null clears it (back to legacy ' +
      'duration behaviour); undefined leaves it unchanged. See PlaylistItemAdvance.',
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
