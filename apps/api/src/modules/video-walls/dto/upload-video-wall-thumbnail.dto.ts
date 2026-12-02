import { ApiProperty } from '@nestjs/swagger';
import { IsBase64, IsNotEmpty, IsString } from 'class-validator';

/**
 * Request body for `POST /v1/video-walls/:id/thumbnail`.
 *
 * Mirrors the design / composition thumbnail upload: the video-wall editor
 * captures a PNG of the canvas on save (client side) and POSTs its base64
 * bytes. The bytes are handed to a BullMQ `thumbnail-gen` job
 * (`entityKind: 'videowall'`) which resizes to a 640px JPEG and stamps
 * `video_walls.thumbnail_url`.
 */
export class UploadVideoWallThumbnailDto {
  @ApiProperty({
    description:
      'Base64-encoded PNG bytes captured from the video-wall canvas on the client. Upper bound ~4 MB decoded.',
  })
  @IsString()
  @IsNotEmpty()
  @IsBase64()
  pngBytesBase64!: string;
}
