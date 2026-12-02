import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { MAX_DIRECT_UPLOAD_BYTES, MEDIA_UPLOAD_GRANT_PROGRESS_PHASES, type MediaUploadGrantProgress } from '@vewport/shared-types';

export class MediaUploadGrantProgressResponseDto implements MediaUploadGrantProgress {
  @ApiProperty({ enum: MEDIA_UPLOAD_GRANT_PROGRESS_PHASES, description: 'Durable checkpoint; unconfirmed does not assert that an operation stopped.' })
  @IsIn(MEDIA_UPLOAD_GRANT_PROGRESS_PHASES) phase!: MediaUploadGrantProgress['phase'];
  @ApiProperty({ minimum: 0, maximum: MAX_DIRECT_UPLOAD_BYTES, description: 'Bytes acknowledged in SQL, excluding an unresolved write.' })
  @IsInt() @Min(0) @Max(MAX_DIRECT_UPLOAD_BYTES) acceptedBytes!: number;
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'Latest caller-supplied chunk operation identity.' })
  @IsOptional() @IsUUID('4') writeOperationId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'Saved caller-supplied completion identity.' })
  @IsOptional() @IsUUID('4') finishOperationId!: string | null;
}
