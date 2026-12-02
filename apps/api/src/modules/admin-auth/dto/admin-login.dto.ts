import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class AdminLoginDto {
  @ApiProperty({ description: 'Admin email', example: 'admin@vewport.com' })
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiProperty({ description: 'Admin password', example: 'correct horse battery staple' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  password!: string;
}
