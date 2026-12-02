import { ApiProperty } from '@nestjs/swagger';
import { IsDefined, IsInt, Max, Min } from 'class-validator';
import { SCREEN_SNAPSHOT_MAX_BYTES, type SnapshotUploadUrlRequest } from '@vewport/shared-types';

export class SnapshotUploadUrlDto implements SnapshotUploadUrlRequest {
  @ApiProperty({
    description: 'Exact byte size of the encoded JPEG, signed before upload.',
    minimum: 1,
    maximum: SCREEN_SNAPSHOT_MAX_BYTES,
    example: 12_345,
  })
  @IsDefined()
  @IsInt()
  @Min(1)
  @Max(SCREEN_SNAPSHOT_MAX_BYTES)
  byteSize!: number;
}
