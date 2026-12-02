import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class RefreshTokenDto {
  @ApiProperty({ description: 'Opaque refresh token issued by /auth/login or /auth/refresh' })
  @IsString()
  @Length(10, 512)
  refreshToken!: string;
}
