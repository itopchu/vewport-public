import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, Length } from 'class-validator';

/**
 * Body for `POST /v1/media/folders`. Creates a folder in the org's media tree
 * (RFC §9). `parentId` omitted (or null) ⇒ a root-level folder; otherwise the
 * folder is nested under an existing, org-owned parent. Sibling-name uniqueness
 * `(org, parentId, name)` is enforced by the service (a duplicate → 409).
 */
export class CreateFolderDto {
  @ApiProperty({
    description: 'Folder display name (unique among its siblings).',
    example: 'Campaigns',
    maxLength: 255,
  })
  @IsString()
  @Length(1, 255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  @ApiPropertyOptional({
    description:
      'Parent folder id (UUID). Omit or send null for a root-level folder. Must belong to the same organization.',
    format: 'uuid',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  parentId?: string | null;
}
