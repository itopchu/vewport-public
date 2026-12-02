import { ApiProperty } from '@nestjs/swagger';
import { OrgRole } from '@vewport/shared-types';

/**
 * Single pending-invitation row as returned by
 * `GET /organizations/me/members/invitations`.
 *
 * Distinct shape from {@link MemberListItemDto} because the underlying
 * row may not have a backing membership the UI should treat as a real
 * member yet.
 */
export class PendingInvitationListItemDto {
  @ApiProperty({ description: 'Invitation id (UUID)' })
  id!: string;

  @ApiProperty({ description: 'Email the invitation was sent to' })
  email!: string;

  @ApiProperty({ description: 'Role to grant on acceptance', enum: OrgRole })
  role!: OrgRole;

  @ApiProperty({ description: 'User id of the inviter (UUID)' })
  invitedByUserId!: string;

  @ApiProperty({
    description:
      "Display name of the inviter (first + last). Falls back to the inviter's email when both names are blank.",
  })
  invitedByName!: string;

  @ApiProperty({ description: 'When the invitation was issued (ISO 8601)' })
  invitedAt!: string;

  @ApiProperty({ description: 'When the invitation token expires (ISO 8601)' })
  expiresAt!: string;
}
