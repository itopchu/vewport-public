import { ApiProperty } from '@nestjs/swagger';
import {
  type AuthOrganization,
  OrgPlan,
  OrgRole,
} from '@vewport/shared-types';

/** One active organization in the caller's session-shaped org list. */
export class AuthOrganizationDto implements AuthOrganization {
  @ApiProperty({ description: 'Organization id (UUID)' })
  id!: string;

  @ApiProperty({ description: 'Organization display name' })
  name!: string;

  @ApiProperty({ description: 'Organization slug' })
  slug!: string;

  @ApiProperty({ description: 'Plan', enum: OrgPlan })
  plan!: OrgPlan;

  @ApiProperty({ description: "Caller's role in this organization", enum: OrgRole })
  role!: OrgRole;
}

/**
 * ADR 182 — result of accepting an invitation from the authenticated inbox.
 * Carries the org just joined plus the caller's refreshed active-org list so
 * the web can switch straight into the new workspace with no extra round-trip.
 */
export class AcceptInvitationResponseDto {
  @ApiProperty({ description: 'Id of the organization the caller just joined (UUID)' })
  joinedOrganizationId!: string;

  @ApiProperty({
    description: "The caller's refreshed active organizations (post-join)",
    type: [AuthOrganizationDto],
  })
  organizations!: AuthOrganizationDto[];
}
