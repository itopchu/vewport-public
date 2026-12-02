import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsUUID } from 'class-validator';
import { MEDIA_UPLOAD_PHASES, type MediaUploadPhase, type MediaUploadStatus } from '@vewport/shared-types';

export class MediaUploadStatusResponseDto implements MediaUploadStatus {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  mediaId!: string;

  @ApiProperty({ enum: [...MEDIA_UPLOAD_PHASES] })
  @IsIn(MEDIA_UPLOAD_PHASES)
  phase!: MediaUploadPhase;

  @ApiProperty({ description: 'A durable verified checkpoint is eligible for bounded recovery readback; storage must still be checked.' })
  @IsBoolean()
  canRecover!: boolean;
}
