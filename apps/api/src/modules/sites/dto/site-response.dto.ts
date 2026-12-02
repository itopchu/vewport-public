import { ApiProperty } from '@nestjs/swagger';
import type { Site, SiteMetadata } from '@vewport/shared-types';

/** Swagger response shape for a Site — mirrors the shared-types {@link Site}. */
export class SiteResponseDto implements Site {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  organizationId!: string;

  @ApiProperty({ example: 'Downtown Store' })
  name!: string;

  @ApiProperty({ example: 'downtown-store' })
  slug!: string;

  @ApiProperty({ nullable: true, example: 'Europe/Amsterdam' })
  timezone!: string | null;

  @ApiProperty({ type: 'object', additionalProperties: true })
  metadata!: SiteMetadata;

  @ApiProperty({ description: 'The org\'s primary site (auto-created, undeletable while default)' })
  isDefault!: boolean;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}
