import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length, MaxLength } from 'class-validator';

export class AdminTotpVerifyDto {
  @ApiProperty({ description: 'Short-lived challenge token from /admin/auth/login' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  challengeToken!: string;

  @ApiProperty({ description: '6-digit authenticator code', example: '123456' })
  @IsString()
  @Length(6, 6)
  code!: string;
}
