import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PlatformAuditLogEntry } from './entities/platform-audit-log.entity';
import { PlatformAuditService } from './platform-audit.service';

/**
 * The platform (SUPER_ADMIN) audit-log writer, in its own module so BOTH the
 * AdminModule (plan-limits / moderation) and the AdminAuthModule (admin-account
 * create/disable/enable) can record durable audit rows without a circular
 * dependency between those two modules.
 */
@Module({
  imports: [TypeOrmModule.forFeature([PlatformAuditLogEntry])],
  providers: [PlatformAuditService],
  exports: [PlatformAuditService],
})
export class PlatformAuditModule {}
