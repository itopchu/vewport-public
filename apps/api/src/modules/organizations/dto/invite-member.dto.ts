import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsEnum, IsIn, MaxLength } from 'class-validator';
import { OrgRole } from '@vewport/shared-types';

const INVITE_ROLES = [OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER] as const;
export type InvitableOrgRole = (typeof INVITE_ROLES)[number];

export class InviteMemberDto {
  @ApiProperty({
    description: 'Email address of the person to invite',
    example: 'new.member@example.com',
    maxLength: 255,
  })
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiProperty({
    description:
      'Role to grant the invited member. Inviting another OWNER is not permitted — owner handoff is a separate flow.',
    enum: INVITE_ROLES,
    example: OrgRole.EDITOR,
  })
  @IsEnum(OrgRole)
  @IsIn(INVITE_ROLES as unknown as OrgRole[], {
    message: 'role must be one of: admin, editor, viewer',
  })
  role!: InvitableOrgRole;
}
