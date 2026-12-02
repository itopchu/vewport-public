import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Response from
 * `POST /organizations/me/members/invitations/:invitationId/resend`.
 *
 * Resending rotates the token (the previous accept-link is invalidated)
 * and bumps `expiresAt` 7 days into the future.
 */
export class ResendInvitationResponseDto {
  @ApiProperty({ description: 'Invitation id (UUID), unchanged across resend.' })
  invitationId!: string;

  @ApiPropertyOptional({
    description:
      'Accept-invite URL with the freshly rotated token. NULL under any real mail transport, for the same reason as the initial invite — resend rotates the same credential, so echoing it back would be the same disclosure. Non-null only on the dev/test console transport.',
    nullable: true,
  })
  acceptUrl!: string | null;

  @ApiProperty({ description: 'New expiry (ISO 8601), bumped 7 days into the future.' })
  expiresAt!: string;
}
