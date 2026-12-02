import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RolesGuard } from '../../common/guards/roles.guard';
import { SiteGuard } from '../../common/guards/site.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { OrganizationsModule } from '../organizations/organizations.module';
import { Screen } from '../screens/entities/screen.entity';
import { SiteEntity } from './entities/site.entity';
import { SitesController } from './sites.controller';
import { SitesService } from './sites.service';

/**
 * Sites (locations) module. Owns the `Site` entity + CRUD, and exports both
 * `SitesService` and the `SiteGuard` so site-scoped feature modules (kiosk,
 * screens, …) can resolve and enforce the active site. Imports
 * `OrganizationsModule` for the org-level guard chain on its own CRUD routes.
 * `Screen` is registered via forFeature only for the delete-guard's
 * screen-ownership count (no module-level coupling to ScreensModule).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([SiteEntity, Screen]),
    forwardRef(() => OrganizationsModule),
  ],
  controllers: [SitesController],
  providers: [SitesService, SiteGuard, TenantGuard, RolesGuard],
  exports: [SitesService, SiteGuard, TypeOrmModule],
})
export class SitesModule {}
