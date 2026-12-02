import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';

/**
 * Query shape of the PUBLIC player HLS master-manifest route
 * (`media/player-hls/:id/master.m3u8`). The route carries no guard — the
 * (org, exp, sig) tuple IS the credential, verified by
 * `PlayerHlsUrlSigner.verifyManifest` before any org-scoped lookup runs.
 */
export class PlayerHlsManifestQueryDto {
  @ApiProperty({
    description:
      'Organization id (UUID) the signature was minted for — the asset lookup is scoped to it.',
    format: 'uuid',
  })
  @IsUUID()
  org!: string;

  @ApiProperty({
    description: 'Signature expiry as a unix timestamp in seconds.',
    example: 1767225600,
  })
  @Transform(({ value }: { value: unknown }) => Number(value))
  @IsInt()
  @Min(1)
  exp!: number;

  @ApiProperty({
    description:
      'base64url HMAC-SHA256 capability signature over (org, asset id, exp).',
    minLength: 16,
    maxLength: 128,
  })
  @IsString()
  @MinLength(16)
  @MaxLength(128)
  sig!: string;
}

/**
 * Query shape of the PUBLIC player HLS variant-playlist route
 * (`media/player-hls/:id/playlist`). Same capability contract as the
 * manifest route, with the (attacker-controllable) variant `key` bound
 * into the signature AND re-checked against the asset's own HLS
 * directories via `MediaUrlSigner.keyBelongsToAsset` (defence in depth).
 */
export class PlayerHlsPlaylistQueryDto extends PlayerHlsManifestQueryDto {
  @ApiProperty({
    description:
      "Bucket-relative variant-playlist key inside the asset's HLS directory.",
    maxLength: 1024,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  key!: string;
}
