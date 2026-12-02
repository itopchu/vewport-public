import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsIn } from 'class-validator';
import { OrgRole } from '@vewport/shared-types';
import type { InvitableOrgRole } from './invite-member.dto';

const UPDATABLE_ROLES = [OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER] as const;

export class UpdateMemberRoleDto {
  @ApiProperty({
    description:
      'New role for the member. Promoting to OWNER is not permitted — owner handoff is a separate flow.',
    enum: UPDATABLE_ROLES,
    example: OrgRole.EDITOR,
  })
  @IsEnum(OrgRole)
  @IsIn(UPDATABLE_ROLES as unknown as OrgRole[], {
    message: 'role must be one of: admin, editor, viewer',
  })
  role!: InvitableOrgRole;
}
