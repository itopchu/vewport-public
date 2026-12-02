import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, Length, ValidateIf } from 'class-validator';

/**
 * Body for `PATCH /v1/media/folders/:id` — rename and/or reparent a folder
 * (RFC §6.2, §9). All fields are optional; supply only what changes.
 *
 *  - `name` present     → rename (re-checks sibling-name uniqueness at the
 *    destination, auto-suffix is NOT applied to folders — a clash is a 409).
 *  - `parentId` present → reparent. An explicit `null` moves it to the org
 *    root; a UUID nests it under that (org-owned) folder. The service rejects a
 *    move into the folder itself or any of its descendants (cycle prevention).
 *
 * The PATCH distinguishes "absent" (leave parent unchanged) from an explicit
 * `null` (move to root). `@ValidateIf` lets `null` through the UUID validator
 * while still rejecting a malformed non-null value.
 */
export class UpdateFolderDto {
  @ApiPropertyOptional({
    description: 'New folder display name (unique among its siblings).',
    example: 'Archived campaigns',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name?: string;

  @ApiPropertyOptional({
    description:
      'New parent folder id (UUID), or null to move to the org root. Omit to leave the parent unchanged. Cannot be the folder itself or any descendant.',
    format: 'uuid',
    nullable: true,
  })
  @IsOptional()
  // Validate the UUID only when a non-null value was supplied; an explicit
  // `null` (move-to-root) skips the UUID check but is preserved on the DTO.
  @ValidateIf((_o, value) => value !== null)
  @IsUUID()
  parentId?: string | null;
}
