import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, MaxLength } from 'class-validator';

export class ForgotPasswordDto {
  @ApiProperty({ description: 'Account email address', example: 'owner@example.com' })
  @IsEmail()
  @MaxLength(255)
  email!: string;
}
