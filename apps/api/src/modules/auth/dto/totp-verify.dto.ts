import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

export class TotpVerifyDto {
  @ApiProperty({ description: 'Short-lived challenge token from POST /auth/login' })
  @IsString()
  @MaxLength(2048)
  challengeToken!: string;

  @ApiProperty({ description: '6-digit authenticator code', example: '123456' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}
