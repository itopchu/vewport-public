import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/**
 * Query for `GET /v1/widgets/data/data-source`. Provide EXACTLY ONE of:
 *  - `spec` — a base64url-encoded {@link import('@vewport/shared-types').DataSourceConfig}
 *    for a PUBLIC inline source (the renderer's default path).
 *  - `dataSourceId` — the id of a SAVED source in the `data_sources` registry;
 *    the proxy resolves it server-side (URL + field mapping + the decrypted auth
 *    header), so an authenticated endpoint can drive a widget without the secret
 *    ever being serialized into the design.
 */
export class DataSourceQueryDto {
  @ApiPropertyOptional({
    description:
      'base64url-encoded JSON DataSourceConfig ({ kind, url, rowsPath?, fields?, hasHeader?, maxRows? }).',
    maxLength: 8192,
  })
  @IsOptional()
  @IsString()
  @MaxLength(8192)
  spec?: string;

  @ApiPropertyOptional({
    description: 'Id of a saved data source (resolved server-side, with managed auth).',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  dataSourceId?: string;
}
