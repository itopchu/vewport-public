import { ApiProperty } from '@nestjs/swagger';
import { SystemRole } from '@vewport/shared-types';

export class UserProfileDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'email' })
  email!: string;

  @ApiProperty({ maxLength: 100 })
  firstName!: string;

  @ApiProperty({ maxLength: 100 })
  lastName!: string;

  @ApiProperty({ nullable: true, maxLength: 1024 })
  avatarUrl!: string | null;

  @ApiProperty()
  emailVerified!: boolean;

  @ApiProperty({ enum: SystemRole, enumName: 'SystemRole' })
  systemRole!: SystemRole;
}
