import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class AdminTotpRecoveryDto {
  @ApiProperty({ description: 'Short-lived challenge token from /admin/auth/login' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  challengeToken!: string;

  @ApiProperty({ description: 'A one-time recovery code', example: 'abcde-12345' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  recoveryCode!: string;
}
