import { ApiProperty } from '@nestjs/swagger';
import { SCREEN_SNAPSHOT_MAX_BYTES } from '@vewport/shared-types';
import {
  IsEnum,
  IsInt,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { SnapshotState } from './snapshot-state.enum';

export class SnapshotCommitDto {
  @ApiProperty({
    description:
      'SHA-256 (hex, lower-case) of the encoded JPEG bytes the player just PUT. Used server-side as the dedup gate — identical hash to the stored value short-circuits to `{ skipped: true }` without invalidating dashboard queries.',
    example: 'b6d5a8c3...64 chars total',
  })
  @IsString()
  @Length(64, 64)
  @Matches(/^[0-9a-f]{64}$/, { message: 'contentHash must be 64 lowercase hex characters' })
  contentHash!: string;

  @ApiProperty({
    description: 'Number of bytes the player just uploaded. Cross-checked against `headObject` size on commit; mismatches reject.',
    minimum: 0,
    maximum: SCREEN_SNAPSHOT_MAX_BYTES,
  })
  @IsInt()
  @Min(0)
  @Max(SCREEN_SNAPSHOT_MAX_BYTES)
  byteSize!: number;

  @ApiProperty({
    description:
      'Capture state. `available` = a real JPEG was uploaded. `unavailable_iframe` / `unavailable_cors` = the player physically could not capture (cross-origin iframe / CORS-tainted HLS); no bytes are expected and the dashboard renders a labelled placeholder.',
    enum: SnapshotState,
  })
  @IsEnum(SnapshotState)
  state!: SnapshotState;
}

export class SnapshotCommitResponseDto {
  @ApiProperty({
    description:
      'true when the content hash matched the previously stored one — server skipped the DB update so dashboards aren\'t spuriously invalidated.',
  })
  skipped!: boolean;

  @ApiProperty({
    description: 'Authoritative wall-clock the server recorded for this snapshot. ISO 8601.',
  })
  updatedAt!: string;
}
