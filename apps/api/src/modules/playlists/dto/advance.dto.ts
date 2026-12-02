import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, Max, Min, ValidateIf } from 'class-validator';
import { ADVANCE_MODES, type AdvanceMode } from '@vewport/shared-types';

/**
 * Max seconds an item may run before advancing — 90 days (7776000 s),
 * matching the per-item duration override cap (the operator UI day picker).
 */
const MAX_ADVANCE_SECONDS = 7_776_000;
/** Max end-to-end video replays before advancing. */
const MAX_ADVANCE_REPLAYS = 10_000;

/** Modes that count end-to-end video replays. */
const MODES_REQUIRING_REPLAYS: readonly AdvanceMode[] = [
  'replays',
  'maxTimeOrReplays',
];

/**
 * Per-item advance configuration (PLAYLIST ADVANCE CONDITIONS).
 *
 * The advance policy now only chooses WHEN to advance early. The item's own
 * Duration (durationSecondsOverride ?? playlist default) is the single source
 * of the play length / safety-net / max-time cap, so `durationSeconds` and
 * `maxSeconds` are DEPRECATED: still accepted (and bounds-checked) for
 * backward compatibility with older clients, but no longer required by any
 * mode and ignored by the resolver. Only `replays` is required, for the
 * replays / maxTimeOrReplays modes.
 */
export class PlaylistItemAdvanceDto {
  @ApiProperty({
    description:
      'When this item advances: duration (after durationSeconds), onEnd (when ' +
      'the video ends, with durationSeconds as a safety net), replays (after N ' +
      'end-to-end video plays), or maxTimeOrReplays (whichever of maxSeconds / ' +
      'N replays comes first).',
    enum: ADVANCE_MODES,
    example: 'onEnd',
  })
  @IsIn(ADVANCE_MODES)
  mode!: AdvanceMode;

  @ApiPropertyOptional({
    description:
      'DEPRECATED — ignored by the resolver. The item Duration is now the single ' +
      'source of the play length / safety net. Accepted for backward compatibility; ' +
      'bounds-checked only when supplied. Max is 90 days (7776000 s).',
    minimum: 1,
    maximum: MAX_ADVANCE_SECONDS,
  })
  @ValidateIf((o: PlaylistItemAdvanceDto) => o.durationSeconds !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAX_ADVANCE_SECONDS)
  durationSeconds?: number;

  @ApiPropertyOptional({
    description:
      'Number of end-to-end video replays before advancing. Required for ' +
      'replays / maxTimeOrReplays.',
    minimum: 1,
    maximum: MAX_ADVANCE_REPLAYS,
  })
  @ValidateIf(
    (o: PlaylistItemAdvanceDto) =>
      MODES_REQUIRING_REPLAYS.includes(o.mode),
  )
  @IsInt()
  @Min(1)
  @Max(MAX_ADVANCE_REPLAYS)
  replays?: number;

  @ApiPropertyOptional({
    description:
      'DEPRECATED — ignored by the resolver. The item Duration is now the max-time ' +
      'cap for maxTimeOrReplays. Accepted for backward compatibility; bounds-checked ' +
      'only when supplied. Max is 90 days (7776000 s).',
    minimum: 1,
    maximum: MAX_ADVANCE_SECONDS,
  })
  @ValidateIf((o: PlaylistItemAdvanceDto) => o.maxSeconds !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAX_ADVANCE_SECONDS)
  maxSeconds?: number;
}
