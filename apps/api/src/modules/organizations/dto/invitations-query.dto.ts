import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

/**
 * Query params for `GET /organizations/me/members/invitations`.
 *
 * - `pending` (default): currently-valid invitations (status === pending
 *    AND expires_at > now())
 * - `expired`: invitations whose token has aged out but were never
 *    accepted (status === pending AND expires_at <= now())
 * - `all`: every invitation row that is not yet accepted (pending +
 *    expired + revoked) — useful for surfacing audit-style history.
 */
export const INVITATION_LIST_STATUS_FILTERS = ['pending', 'expired', 'all'] as const;
export type InvitationListStatusFilter = (typeof INVITATION_LIST_STATUS_FILTERS)[number];

export class InvitationsQueryDto {
  @ApiPropertyOptional({
    description: 'Status filter for the invitations list',
    enum: INVITATION_LIST_STATUS_FILTERS,
    default: 'pending',
  })
  @IsOptional()
  @IsIn(INVITATION_LIST_STATUS_FILTERS as unknown as string[])
  status?: InvitationListStatusFilter;
}
