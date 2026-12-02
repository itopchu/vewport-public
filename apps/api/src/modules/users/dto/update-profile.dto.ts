import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUrl,
  Length,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class UpdateProfileDto {
  @ApiPropertyOptional({ description: 'First name', example: 'Ada', maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  firstName?: string;

  @ApiPropertyOptional({ description: 'Last name', example: 'Lovelace', maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  lastName?: string;

  @ApiPropertyOptional({
    description: 'Absolute https URL of the user avatar. Pass null to clear.',
    example: 'https://cdn.example.com/avatars/ada.png',
    nullable: true,
    maxLength: 1024,
  })
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(1024)
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  avatarUrl?: string | null;
}
