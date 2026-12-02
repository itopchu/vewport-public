import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import { StreamAuthType, StreamProtocol } from '@vewport/shared-types';
import { IsPublicUrl } from '../../../common/validators/is-public-url.validator';

/**
 * Body for `POST /v1/media/streams`. Creates a STREAM media asset from an
 * external URL played in a real `<video>` (HLS via hls.js, or a progressive
 * `file` source), optionally behind an authenticated connection.
 *
 * `@IsUrl` enforces an absolute http(s) URL up front. The service performs
 * the authoritative protocol gate: only browser-native protocols (`hls` /
 * `file` in v1) are accepted — every reserved protocol (`dash`/`webrtc`/
 * `rtsp`/`rtmp`/`srt`/`mpegts`) is rejected with a clear "needs a customer
 * restream gateway" message.
 *
 * SECURITY: `secret` is WRITE-ONLY — it is encrypted at rest immediately and
 * never echoed back in any response, list payload, or log line.
 */
export class CreateStreamDto {
  @ApiProperty({
    description: 'External stream URL (http/https). HLS .m3u8 or a progressive mp4/webm.',
    example: 'https://cdn.example.com/live/stream.m3u8',
    maxLength: 2048,
  })
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(2048)
  url!: string;

  @ApiProperty({
    description:
      'Stream transport protocol. Only browser-native protocols (hls, file) are accepted in v1; others are reserved and rejected.',
    enum: StreamProtocol,
    example: StreamProtocol.HLS,
  })
  @IsEnum(StreamProtocol)
  protocol!: StreamProtocol;

  @ApiPropertyOptional({
    description: 'Display name for the asset. Defaults to the URL host when omitted.',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ description: 'Tag array', type: [String], maxItems: 32 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  tags?: string[];

  // ── Optional authenticated connection ──

  @ApiPropertyOptional({
    description: 'Authentication method for the stream. Omitted ⇒ none.',
    enum: StreamAuthType,
  })
  @IsOptional()
  @IsEnum(StreamAuthType)
  authType?: StreamAuthType;

  @ApiPropertyOptional({
    description: 'Basic-auth username (only used when authType=basic).',
    maxLength: 256,
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  username?: string;

  @ApiPropertyOptional({
    description: 'Custom header name (only used when authType=header).',
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  headerName?: string;

  @ApiPropertyOptional({
    description:
      'Public https endpoint Vewport calls SERVER-SIDE to mint a short-lived signed URL (authType=signedUrl). Vewport sends `GET <endpoint>?exp=<unix>` with `Authorization: Bearer <your secret>`; respond 2xx with the signed media URL as JSON ({"url"|"signedUrl":...}) or text/plain. The secret stays server-side and never reaches the player. Redirects are not followed. Omitted ⇒ the secret is appended to the stored URL as `?key=<token>` (the token-in-URL CDN pattern, where the token necessarily reaches the browser).',
    maxLength: 2048,
  })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @IsPublicUrl()
  @MaxLength(2048)
  refreshEndpoint?: string;

  @ApiPropertyOptional({
    description:
      'WRITE-ONLY auth secret (password / bearer token / header value / signing key). Encrypted at rest immediately and never returned.',
    maxLength: 4096,
    writeOnly: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  secret?: string;
}
