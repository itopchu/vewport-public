import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { PlayerApiModule } from '../player-api/player-api.module';
import { Screen } from '../screens/entities/screen.entity';
import { ScreensModule } from '../screens/screens.module';
import { ScreenDiagnostic } from './entities/screen-diagnostic.entity';
import { ScreenDiagnosticsController } from './screen-diagnostics.controller';
import { ScreenDiagnosticsService } from './screen-diagnostics.service';

/**
 * Screen-diagnostics module — owns the `screen_diagnostics` table and the
 * player crash-diagnostics surface mounted under `/v1/screens`.
 *
 * Imports:
 *   - PlayerApiModule  — provides the ScreenTokenGuard + CurrentScreen
 *     decorator used by the player-facing `POST :id/diagnostics`.
 *   - ScreensModule    — provides ScreensService for the dashboard read's
 *     tenant-scoped screen existence check.
 *   - AuthModule       — provides JwtAuthGuard for the dashboard read.
 *   - OrganizationsModule — backs the TenantGuard used on the read path.
 *
 * `Screen` is registered in `forFeature` so the ScreenTokenGuard (which
 * injects the Screen repository) resolves within this module's context.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ScreenDiagnostic, Screen]),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => PlayerApiModule),
    forwardRef(() => ScreensModule),
  ],
  controllers: [ScreenDiagnosticsController],
  providers: [ScreenDiagnosticsService],
  exports: [ScreenDiagnosticsService],
})
export class ScreenDiagnosticsModule {}
