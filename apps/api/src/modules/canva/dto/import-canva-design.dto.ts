import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/** Body for `POST /v1/canva/designs/:designId/import`. */
export class ImportCanvaDesignDto {
  @ApiPropertyOptional({
    description: 'Display name for the imported media asset. Defaults to the Canva design title.',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;
}
