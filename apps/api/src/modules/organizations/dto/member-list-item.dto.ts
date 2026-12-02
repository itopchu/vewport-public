import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrgRole } from '@vewport/shared-types';

export class MemberListItemDto {
  @ApiProperty({ description: 'Membership id (UUID)' })
  id!: string;

  @ApiProperty({ description: 'User id (UUID)' })
  userId!: string;

  @ApiProperty({ description: 'Member email' })
  email!: string;

  @ApiProperty({ description: 'Member first name' })
  firstName!: string;

  @ApiProperty({ description: 'Member last name' })
  lastName!: string;

  @ApiPropertyOptional({ description: 'Avatar URL, or null if none', nullable: true })
  avatarUrl!: string | null;

  @ApiProperty({ description: 'Role in the organization', enum: OrgRole })
  role!: OrgRole;

  @ApiProperty({ description: 'Whether the membership is currently active' })
  isActive!: boolean;

  @ApiProperty({ description: 'Whether the user has accepted (finished onboarding)' })
  emailVerified!: boolean;

  @ApiProperty({ description: 'When the membership was created (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({
    description:
      "ISO 8601 timestamp of the user's last successful login, or null if the user has never logged in (e.g. an invitation that has not yet been accepted, or an account that pre-dates the last_login_at column).",
    nullable: true,
    example: '2026-04-29T12:34:56.000Z',
  })
  lastLoginAt!: string | null;
}
