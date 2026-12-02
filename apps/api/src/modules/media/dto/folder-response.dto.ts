import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { MediaFolder as MediaFolderDTO } from '@vewport/shared-types';
import type { MediaFolder } from '../entities/media-folder.entity';

/**
 * Public DTO for a single media folder. Dates are serialized to ISO-8601 so the
 * wire shape matches every other Vewport response (the entity stores `Date`).
 *
 * `GET /v1/media/folders` returns a FLAT array of these as the envelope `data`
 * (#21). The server no longer assembles a `tree` — the web client nests its
 * sidebar from each folder's `parentId`. The `MediaFolderTreeNode` shape used
 * for that client-side assembly still lives in `@vewport/shared-types`.
 */
export class MediaFolderResponseDto implements MediaFolderDTO {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  parentId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

/** Serialise a `MediaFolder` entity row into the public DTO. */
export function toMediaFolderResponse(folder: MediaFolder): MediaFolderDTO {
  return {
    id: folder.id,
    organizationId: folder.organizationId,
    parentId: folder.parentId,
    name: folder.name,
    createdAt:
      folder.createdAt instanceof Date
        ? folder.createdAt.toISOString()
        : String(folder.createdAt),
    updatedAt:
      folder.updatedAt instanceof Date
        ? folder.updatedAt.toISOString()
        : String(folder.updatedAt),
  };
}
