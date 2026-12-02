import { ApiProperty } from '@nestjs/swagger';
import { MemberListItemDto } from './member-list-item.dto';

/**
 * Response shape from
 * `POST /organizations/me/members/:membershipId/transfer-ownership`.
 *
 * Returns BOTH affected rows so the caller can re-render the team
 * table cleanly without a follow-up list call.
 */
export class TransferOwnershipResponseDto {
  @ApiProperty({ type: MemberListItemDto, description: 'The newly promoted OWNER.' })
  newOwner!: MemberListItemDto;

  @ApiProperty({
    type: MemberListItemDto,
    description: 'The previous OWNER, now demoted to ADMIN.',
  })
  previousOwner!: MemberListItemDto;
}
