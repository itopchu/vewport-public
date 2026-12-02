import { ApiProperty } from '@nestjs/swagger';
import type { DiscoverableOrganization } from '@vewport/shared-types';

/**
 * ADR 182 — an organization the caller could request to join
 * (`GET /v1/organizations/discoverable`): its verified domain matches the
 * caller's verified email domain and its access policy admits them.
 */
export class DiscoverableOrganizationDto implements DiscoverableOrganization {
  @ApiProperty({ description: 'Organization id (UUID)' })
  id!: string;

  @ApiProperty({ description: 'Organization display name' })
  name!: string;

  @ApiProperty({ description: 'Organization logo URL, or null', nullable: true })
  logoUrl!: string | null;

  @ApiProperty({ description: 'Active member count' })
  memberCount!: number;
}
