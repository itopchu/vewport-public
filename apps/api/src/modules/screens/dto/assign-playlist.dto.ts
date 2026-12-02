import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID, ValidateIf } from 'class-validator';

export class AssignPlaylistDto {
  @ApiPropertyOptional({
    description:
      'Target playlist UUID. Pass `null` explicitly to clear the assignment. Omit the property to leave unchanged — but this endpoint always sets the field, so null or a UUID is required.',
    format: 'uuid',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf(
    (_object: unknown, value: unknown) => value !== null && value !== undefined,
  )
  @IsUUID()
  playlistId!: string | null;
}
