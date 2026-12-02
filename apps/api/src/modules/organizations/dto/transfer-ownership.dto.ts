import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, MaxLength } from 'class-validator';

/**
 * Body for
 * `POST /organizations/me/members/:membershipId/transfer-ownership`.
 *
 * The caller must echo the *target* membership's email exactly (case
 * insensitive). This is a UX safety guard: ownership transfer is
 * irreversible without the new owner's cooperation, so we want a
 * second-channel confirmation instead of a single click.
 */
export class TransferOwnershipDto {
  @ApiProperty({
    description:
      "Email of the target membership — must match exactly (case insensitive). Acts as a typed confirmation guard against fat-finger transfers.",
    example: 'new.owner@example.com',
    maxLength: 255,
  })
  @IsEmail()
  @IsNotEmpty()
  @MaxLength(255)
  confirmEmail!: string;
}
