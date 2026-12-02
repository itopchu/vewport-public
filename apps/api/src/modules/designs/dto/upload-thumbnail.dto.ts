import { ApiProperty } from '@nestjs/swagger';
import { IsBase64, IsNotEmpty, IsString } from 'class-validator';

export class UploadThumbnailDto {
  @ApiProperty({
    description:
      'Base64-encoded PNG bytes captured by `engine.exportAsImage("png")` on the client. Upper bound ~4 MB decoded.',
  })
  @IsString()
  @IsNotEmpty()
  @IsBase64()
  pngBytesBase64!: string;
}
