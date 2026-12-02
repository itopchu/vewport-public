import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsMimeType, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { MAX_DIRECT_UPLOAD_BYTES, type ReserveMediaUploadGrantRequest } from '@vewport/shared-types';

export class ReserveMediaUploadGrantDto implements ReserveMediaUploadGrantRequest {
  @ApiProperty({ format: 'uuid', description: 'Fresh client intent UUID; keep it for recovery of an uncertain response.' })
  @IsUUID('4') clientNonce!: string;

  @ApiProperty({ minLength: 1, maxLength: 255, description: 'Original media filename, without control characters.' })
  @IsString() @Length(1, 255) @Matches(/^[^\p{Cc}]+$/u) filename!: string;

  @ApiProperty({ minimum: 1, maximum: MAX_DIRECT_UPLOAD_BYTES, description: 'Exact total size for the reserved upload.' })
  @IsInt() @Min(1) @Max(MAX_DIRECT_UPLOAD_BYTES) size!: number;

  @ApiProperty({ maxLength: 128, description: 'Media MIME type, normalized by the existing media input policy.' })
  @IsMimeType() @MaxLength(128) mimeType!: string;
}
