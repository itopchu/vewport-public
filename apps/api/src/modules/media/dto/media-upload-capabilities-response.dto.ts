import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsArray, IsBoolean, IsIn, IsInt, Max, Min } from 'class-validator';
import { MAX_DIRECT_UPLOAD_BYTES, MEDIA_UPLOAD_GRANT_PROTOCOL, MEDIA_UPLOAD_PART_BYTES, type MediaUploadCapabilities } from '@vewport/shared-types';
import { controlledUploadMimeTypes } from '../util/controlled-upload-profile.util';

const supportedMimeTypes = controlledUploadMimeTypes(true);

export class MediaUploadCapabilitiesResponseDto implements MediaUploadCapabilities {
  @ApiProperty() @IsBoolean() enabled!: boolean;
  @ApiProperty({ enum: [MEDIA_UPLOAD_GRANT_PROTOCOL] }) @Equals(MEDIA_UPLOAD_GRANT_PROTOCOL) protocol!: typeof MEDIA_UPLOAD_GRANT_PROTOCOL;
  @ApiProperty({ enum: [MEDIA_UPLOAD_PART_BYTES] }) @IsInt() @Equals(MEDIA_UPLOAD_PART_BYTES) partBytes!: number;
  @ApiProperty({ minimum: MEDIA_UPLOAD_PART_BYTES, maximum: MAX_DIRECT_UPLOAD_BYTES }) @IsInt() @Min(MEDIA_UPLOAD_PART_BYTES) @Max(MAX_DIRECT_UPLOAD_BYTES) maxFileBytes!: number;
  @ApiProperty({ type: [String], enum: supportedMimeTypes, description: 'Currently enabled MIME types; MP4 requires the separate video rollout flag.' }) @IsArray() @IsIn(supportedMimeTypes, { each: true }) mimeTypes!: string[];
}
