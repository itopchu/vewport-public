import { ApiProperty } from '@nestjs/swagger';
import { IsBase64, IsNotEmpty, IsString } from 'class-validator';

/**
 * Request body for `POST /v1/compositions/:id/thumbnail`.
 *
 * Mirrors the design thumbnail upload: the composer captures a PNG of the
 * canvas on save (client side) and POSTs its base64 bytes. The bytes are
 * handed to a BullMQ `thumbnail-gen` job (`entityKind: 'composition'`) which
 * resizes to a 640px JPEG and stamps `compositions.thumbnail_url`.
 */
export class UploadCompositionThumbnailDto {
  @ApiProperty({
    description:
      'Base64-encoded PNG bytes captured from the composition canvas on the client. Upper bound ~4 MB decoded.',
  })
  @IsString()
  @IsNotEmpty()
  @IsBase64()
  pngBytesBase64!: string;
}
