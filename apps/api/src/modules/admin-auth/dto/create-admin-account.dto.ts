import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString, Length, MaxLength } from 'class-validator';

export class CreateAdminAccountDto {
  @ApiProperty({ description: 'New admin email', example: 'fixture-account-12@example.invalid' })
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiProperty({ description: 'Display name', example: 'Jordan Ops', maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  displayName!: string;

  @ApiProperty({
    description: 'Initial password (the admin should rotate it + arm TOTP on first login)',
    minLength: 12,
    maxLength: 255,
  })
  @IsString()
  @Length(12, 255)
  password!: string;
}
