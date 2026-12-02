import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, ValidateIf } from 'class-validator';
import type { MoveMediaRequest } from '@vewport/shared-types';

/**
 * Body for `PATCH /v1/media/:id/move` (RFC §6.2, §9). Relocates a file-entry
 * into a folder. `folderId === null` moves it to the org root; a UUID nests it
 * under that (org-owned) folder. The service validates folder ownership and
 * auto-suffixes the file name on a collision at the destination (never blocks,
 * never overwrites). `folderId` is REQUIRED (an explicit null is the
 * move-to-root signal); a missing field is a 400.
 */
export class MoveMediaDto implements MoveMediaRequest {
  @ApiProperty({
    description:
      'Destination folder id (UUID), or null to move the asset to the org root.',
    format: 'uuid',
    nullable: true,
    required: true,
  })
  // Allow an explicit `null` (root) through the UUID validator while still
  // rejecting a malformed non-null value. `null` is a deliberate, valid signal
  // here (unlike the optional reparent on a folder), so there is no @IsOptional.
  @ValidateIf((_o, value) => value !== null)
  @IsUUID()
  folderId!: string | null;
}
