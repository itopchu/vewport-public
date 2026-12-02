import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { ScreenCommand } from '@vewport/shared-types';

export class SendCommandDto {
  @ApiProperty({
    description: 'Command to dispatch to the paired screen',
    enum: ScreenCommand,
    example: ScreenCommand.REFRESH,
  })
  @IsEnum(ScreenCommand)
  command!: ScreenCommand;
}
