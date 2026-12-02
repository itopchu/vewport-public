import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PendingInvitationListItemDto } from './pending-invitation-list-item.dto';

export class InviteMemberResponseDto {
  @ApiProperty({
    type: PendingInvitationListItemDto,
    description:
      'The pending invitation just issued. ADR 182 (consent-at-accept): an invite NO LONGER creates a membership — the invitee appears only in the Invitations tab until they accept, which is what mints the active membership.',
  })
  invitation!: PendingInvitationListItemDto;

  @ApiPropertyOptional({
    description:
      'Accept-invite URL. NULL under any real mail transport — the raw token it carries is a credential and must reach the invitee through their mailbox and nowhere else. Non-null only on the dev/test console transport, where no mail is actually sent, so smoke tests can consume the token.',
    nullable: true,
  })
  acceptUrl!: string | null;
}
