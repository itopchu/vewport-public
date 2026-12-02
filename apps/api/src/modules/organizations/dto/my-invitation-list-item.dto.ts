import { ApiProperty } from '@nestjs/swagger';
import { type MyInvitationListItem, OrgRole } from '@vewport/shared-types';

/**
 * ADR 182 — one pending cross-org invitation in the AUTHENTICATED caller's
 * inbox (`GET /v1/invitations/me`). Names the ORG (not the invitee), because
 * this is the invitee's own view across every org that has invited them.
 */
export class MyInvitationListItemDto implements MyInvitationListItem {
  @ApiProperty({ description: 'Invitation id (UUID)' })
  id!: string;

  @ApiProperty({ description: 'Inviting organization id (UUID)' })
  organizationId!: string;

  @ApiProperty({ description: 'Inviting organization display name' })
  organizationName!: string;

  @ApiProperty({ description: 'Role to grant on acceptance', enum: OrgRole })
  role!: OrgRole;

  @ApiProperty({ description: 'Display name of the inviter (falls back to email)' })
  invitedByName!: string;

  @ApiProperty({ description: 'When the invitation was issued (ISO 8601)' })
  invitedAt!: string;

  @ApiProperty({ description: 'When the invitation token expires (ISO 8601)' })
  expiresAt!: string;
}
