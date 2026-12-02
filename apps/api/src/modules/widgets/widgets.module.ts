import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { DataSourcesModule } from '../data-sources/data-sources.module';
import { WidgetsController } from './widgets.controller';
import { WidgetsService } from './widgets.service';

@Module({
  imports: [
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    // P1c managed-auth — resolve a saved `dataSourceId` (with its decrypted
    // auth header) inside the proxy.
    DataSourcesModule,
  ],
  controllers: [WidgetsController],
  providers: [WidgetsService],
  exports: [WidgetsService],
})
export class WidgetsModule {}
