import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { PlaylistDefaultsDto } from './playlist-defaults.dto';

export class CreatePlaylistDto {
  @ApiProperty({ description: 'Playlist name', example: 'Lobby rotation', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @Length(1, 255)
  name!: string;

  @ApiPropertyOptional({ description: 'Free-text description', maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({
    description: 'Default duration + transition applied when per-item overrides are null',
    type: PlaylistDefaultsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlaylistDefaultsDto)
  defaults?: PlaylistDefaultsDto;
}
