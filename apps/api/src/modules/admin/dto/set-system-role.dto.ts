import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { SystemRole } from '@vewport/shared-types';

export class SetSystemRoleDto {
  @ApiProperty({ enum: SystemRole, example: SystemRole.SUPER_ADMIN })
  @IsEnum(SystemRole)
  systemRole!: SystemRole;
}
