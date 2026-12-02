import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class CompleteMediaUploadGrantDto {
  @ApiProperty({ format: 'uuid', description: 'Stable caller identity for one completion; reuse after an uncertain response.' })
  @IsUUID('4') operationId!: string;
}
