import { ApiProperty } from '@nestjs/swagger';

export class PairingChallengeDto {
  @ApiProperty({
    description:
      'Short-lived pairing code entered on the screen device to complete pairing.',
    example: 'ABCD-1234',
  })
  code!: string;

  @ApiProperty({
    description: 'ISO 8601 timestamp at which this pairing code expires.',
    example: '2026-04-21T21:00:00.000Z',
  })
  expiresAt!: string;
}
