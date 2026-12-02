import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import {
  SCREEN_RECORDING_MAX_DURATION_SEC,
  SCREEN_RECORDING_MIN_DURATION_SEC,
} from '../../../workers/screen-recording.constants';

/**
 * Screen-capture (SA-16 / ST-11) — body for
 * `POST /v1/screens/:id/recordings`.
 *
 * The duration is bounded to the supported window; the service additionally
 * clamps it, so an out-of-range value that slips a validation edge can never
 * pin a worker.
 */
export class StartScreenRecordingDto {
  @ApiProperty({
    description: 'How long to record the screen, in seconds.',
    example: 30,
    minimum: SCREEN_RECORDING_MIN_DURATION_SEC,
    maximum: SCREEN_RECORDING_MAX_DURATION_SEC,
  })
  @IsInt()
  @Min(SCREEN_RECORDING_MIN_DURATION_SEC)
  @Max(SCREEN_RECORDING_MAX_DURATION_SEC)
  durationSeconds!: number;
}
