import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class TotpRecoveryDto {
  @ApiProperty({ description: 'Short-lived challenge token from POST /auth/login' })
  @IsString()
  @MaxLength(2048)
  challengeToken!: string;

  @ApiProperty({
    description: 'One of the one-time recovery codes (dashes/spaces/case ignored)',
    example: 'K7QF-3M2A-XZ4T-9WNP-5RJH-2BCD-EY',
  })
  // Length bounds only (no format @Matches): the current codes are 128-bit
  // grouped base32 (~32 chars incl. dashes), but MinLength stays at 8 so
  // legacy 40-bit codes issued before the entropy bump still validate until a
  // user regenerates. `hashRecoveryCode` strips dashes/spaces + lowercases, so
  // format is normalised at hash time, not here.
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  recoveryCode!: string;
}
