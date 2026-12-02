import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Length } from 'class-validator';

/**
 * Body for `POST /v1/templates/:id/create-design`.
 * Only the new design's name is taken from the caller �?" width/height/canvas
 * are inherited from the template.
 */
export class CreateDesignFromTemplateDto {
  @ApiProperty({
    description: 'Name for the new design',
    example: 'Lobby welcome (from Welcome Lobby template)',
    minLength: 1,
    maxLength: 255,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;
}
