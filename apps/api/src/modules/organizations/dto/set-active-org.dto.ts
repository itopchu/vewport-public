import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

/**
 * ADR 182 — body for `PATCH /v1/organizations/me/active`. Records the caller's
 * last-active org (`users.last_active_org_id`) so the multi-workspace chooser
 * can default to it. The caller must have an ACTIVE membership in the org.
 */
export class SetActiveOrgDto {
  @ApiProperty({ description: 'Organization id to mark as last-active (UUID)' })
  @IsUUID()
  organizationId!: string;
}
