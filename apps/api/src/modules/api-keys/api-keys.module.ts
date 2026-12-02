import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApiKeyGuard } from '../../common/guards/api-key.guard';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { UsersModule } from '../users/users.module';
import { ApiKeysController } from './api-keys.controller';
import { ApiKeysService } from './api-keys.service';
import { ApiKey } from './entities/api-key.entity';

/**
 * Phase 6 Track M0. Owns the `ApiKey` entity, the `/v1/api-keys` CRUD
 * surface, and the two cross-cutting guards (`ApiKeyGuard`, `DualAuthGuard`)
 * that let read endpoints accept either a JWT or an `X-API-Key` header.
 *
 * The guards are providers here so feature modules (Screens, Designs, Media,
 * Playlists, Schedules) can import this module and `@UseGuards(DualAuthGuard)`
 * without having to individually wire `ApiKeysService`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ApiKey]),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => UsersModule),
    AuditLogModule,
  ],
  controllers: [ApiKeysController],
  providers: [ApiKeysService, ApiKeyGuard, DualAuthGuard],
  exports: [ApiKeysService, ApiKeyGuard, DualAuthGuard],
})
export class ApiKeysModule {}
