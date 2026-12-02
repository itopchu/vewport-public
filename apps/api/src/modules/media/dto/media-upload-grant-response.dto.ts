import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsBoolean, IsDefined, IsIn, IsInt, IsISO8601, IsMimeType, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { MAX_DIRECT_UPLOAD_BYTES, MEDIA_UPLOAD_GRANT_PROTOCOL, MEDIA_UPLOAD_GRANT_STATES, type MediaUploadGrantSnapshot, type MediaUploadGrantState } from '@vewport/shared-types';
import { MediaUploadGrantProgressResponseDto } from './media-upload-grant-progress-response.dto';

export class MediaUploadGrantResponseDto implements MediaUploadGrantSnapshot {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') clientNonce!: string;
  @ApiProperty({ enum: [MEDIA_UPLOAD_GRANT_PROTOCOL] }) @Equals(MEDIA_UPLOAD_GRANT_PROTOCOL) protocol!: typeof MEDIA_UPLOAD_GRANT_PROTOCOL;
  @ApiProperty({ enum: [1] }) @IsInt() @Equals(1) generation!: 1;
  @ApiProperty({ enum: MEDIA_UPLOAD_GRANT_STATES }) @IsIn(MEDIA_UPLOAD_GRANT_STATES) state!: MediaUploadGrantState;
  @ApiProperty({ maxLength: 255 }) @IsString() @MaxLength(255) filename!: string;
  @ApiProperty({ maxLength: 128 }) @IsMimeType() @MaxLength(128) mimeType!: string;
  @ApiProperty({ minimum: 1, maximum: MAX_DIRECT_UPLOAD_BYTES }) @IsInt() @Min(1) @Max(MAX_DIRECT_UPLOAD_BYTES) expectedBytes!: number;
  @ApiProperty({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) reservedBytes!: number;
  @ApiProperty({ format: 'date-time' }) @IsISO8601() createdAt!: string;
  @ApiProperty({ format: 'date-time' }) @IsISO8601() expiresAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) @IsOptional() @IsISO8601() closedAt!: string | null;
  @ApiProperty({ description: 'Controlled HTTP support for this input; current state and authority still govern every operation.' }) @IsBoolean() canUpload!: boolean;
  @ApiProperty({ type: MediaUploadGrantProgressResponseDto, description: 'Durable progress; does not grant transport authority or release held capacity.' })
  @IsDefined() @ValidateNested() @Type(() => MediaUploadGrantProgressResponseDto) progress!: MediaUploadGrantProgressResponseDto;
  @ApiProperty({ type: String, format: 'date-time', nullable: true, description: 'Durable request fence; does not assert remote writes stopped or capacity was released.' })
  @IsOptional() @IsISO8601() cancellationRequestedAt!: string | null;
}
