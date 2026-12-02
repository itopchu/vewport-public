import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { AuditLogController } from './audit-log.controller';
import { AuditLogService } from './audit-log.service';
import { AuditLogEntry } from './entities/audit-log-entry.entity';

/**
 * People-action audit log module.
 *
 * Owns the `AuditLogEntry` entity and the read-only `/v1/audit-log`
 * surface. `AuditLogService` is exported so feature modules (members,
 * api-keys) can inject it and call `record(...)` after a sensitive
 * action succeeds.
 *
 * Imports:
 *  - `AuthModule` — provides `JwtAuthGuard` for the controller.
 *  - `OrganizationsModule` — provides `TenantGuard` + `RolesGuard`.
 *
 * Both are wrapped in `forwardRef` to stay consistent with the rest of
 * the codebase and to keep the module robust if those modules later
 * import this one (e.g. OrganizationsModule does, to wire `record`).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AuditLogEntry]),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
  ],
  controllers: [AuditLogController],
  providers: [AuditLogService],
  exports: [AuditLogService],
})
export class AuditLogModule {}
