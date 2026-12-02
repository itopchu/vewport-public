import { ApiProperty } from '@nestjs/swagger';
import type { SnapshotUploadUrlBundle } from '@vewport/shared-types';

export class SnapshotUploadUrlResponseDto implements SnapshotUploadUrlBundle {
  @ApiProperty({
    description:
      'Short-TTL signed PUT URL the player uses to upload the encoded JPEG bytes directly to object storage. Content-type and content-length are pinned in the signature; mismatched headers fail with 403 at the bucket.',
  })
  uploadUrl!: string;

  @ApiProperty({
    description:
      'Server-derived storage key for this screen. Commit derives the same key; the player cannot choose a different slot.',
  })
  key!: string;

  @ApiProperty({
    description: 'Pinned content-type the player must send.',
    example: 'image/jpeg',
  })
  contentType!: string;

  @ApiProperty({
    description:
      'Maximum accepted encoded JPEG size. The signature binds the exact requested byteSize within this bound.',
    example: 60_000,
  })
  maxBytes!: number;

  @ApiProperty({
    description: 'ISO 8601 wall-clock when the signature expires.',
  })
  expiresAt!: string;
}
