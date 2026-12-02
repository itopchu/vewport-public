import { SetMetadata, type CustomDecorator } from '@nestjs/common';
import { OrgRole } from '@vewport/shared-types';

export const ROLES_KEY = 'roles';

export const Roles = (...roles: OrgRole[]): CustomDecorator<typeof ROLES_KEY> =>
  SetMetadata(ROLES_KEY, roles);
