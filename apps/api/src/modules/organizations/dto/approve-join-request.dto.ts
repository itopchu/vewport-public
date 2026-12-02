import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional } from 'class-validator';
import { OrgRole } from '@vewport/shared-types';

const APPROVE_ROLES = [OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER] as const;

/**
 * ADR 182 — body for `POST /v1/organizations/me/join-requests/:reqId/approve`.
 * The role to grant. Optional — defaults to VIEWER (least privilege; there is
 * no "MEMBER" org role). OWNER is never grantable here (handoff is a separate
 * flow).
 */
export class ApproveJoinRequestDto {
  @ApiPropertyOptional({
    description: 'Role to grant the approved member (default: viewer)',
    enum: APPROVE_ROLES,
    example: OrgRole.VIEWER,
  })
  @IsOptional()
  @IsEnum(OrgRole)
  @IsIn(APPROVE_ROLES as unknown as OrgRole[], {
    message: 'role must be one of: admin, editor, viewer',
  })
  role?: OrgRole;
}
