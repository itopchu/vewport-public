import { ApiProperty } from '@nestjs/swagger';
import { type JoinRequestListItem, JoinRequestStatus } from '@vewport/shared-types';

/**
 * ADR 182 — one join request in the OWNER/ADMIN review list
 * (`GET /v1/organizations/me/join-requests`).
 */
export class JoinRequestListItemDto implements JoinRequestListItem {
  @ApiProperty({ description: 'Join request id (UUID)' })
  id!: string;

  @ApiProperty({ description: 'Target organization id (UUID)' })
  organizationId!: string;

  @ApiProperty({ description: 'Requesting user id (UUID)' })
  userId!: string;

  @ApiProperty({ description: 'Requester email' })
  email!: string;

  @ApiProperty({ description: 'Requester display name (falls back to email)' })
  requesterName!: string;

  @ApiProperty({ description: 'Request status', enum: JoinRequestStatus })
  status!: JoinRequestStatus;

  @ApiProperty({ description: 'When the request was created (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({ description: 'When it was decided (ISO 8601), or null', nullable: true })
  decidedAt!: string | null;
}
