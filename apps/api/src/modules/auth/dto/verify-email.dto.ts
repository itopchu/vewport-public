import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class VerifyEmailDto {
  @ApiProperty({
    description:
      'Opaque verification token issued by POST /v1/users/me/resend-verification. ' +
      '32 random bytes, base64url-encoded. Single-use, expires 24h after issuance.',
    minLength: 16,
    maxLength: 512,
    example: 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA',
  })
  @IsString()
  @Length(16, 512)
  token!: string;
}
