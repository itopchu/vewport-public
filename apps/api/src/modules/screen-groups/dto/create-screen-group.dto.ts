import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';

export class CreateScreenGroupDto {
  @ApiProperty({
    description: 'Screen group name (unique per organization, case-insensitive)',
    example: 'Lobby Displays',
    minLength: 1,
    maxLength: 120,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 120)
  name!: string;

  @ApiPropertyOptional({
    description: 'Optional free-form description of the group',
    example: 'All screens located in the main lobby',
    maxLength: 2000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}
