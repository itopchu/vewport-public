import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { SitesModule } from '../sites/sites.module';
import { Screen } from '../screens/entities/screen.entity';
import { KioskAppEntity } from './entities/kiosk-app.entity';
import { KioskCatalogEntity } from './entities/kiosk-catalog.entity';
import { KioskDeviceEntity } from './entities/kiosk-device.entity';
import { KioskOrderEntity } from './entities/kiosk-order.entity';
import { QueueTicketEntity } from './entities/queue-ticket.entity';
import { KioskController } from './kiosk.controller';
import { KioskService } from './kiosk.service';
import { NoopPaymentProvider } from './payment/noop-payment.provider';
import { PaymentProviderRegistry } from './payment/payment-provider.registry';
import { ManualCatalogConnector } from './pos/manual-catalog.connector';
import { PosConnectorRegistry } from './pos/pos-connector.registry';

/**
 * Interactive-kiosk layer. Owns Kiosk Apps, catalogs, orders, and the
 * now-serving queue, plus the payment + POS connector seams (no-op / manual
 * today). The Screen repo is registered here (read-only use) so the service can
 * tenant-scope a screenId without depending on ScreensModule — that keeps the
 * dependency one-way: ScreensModule imports KioskModule so its gateway can route
 * the inbound `kiosk:event` into {@link KioskService}.
 *
 * Auth/Organizations supply the shared JWT/tenant/role guards (forwardRef
 * matches the rest of the module graph). SitesModule supplies the SiteGuard +
 * SitesService for second-level (org × site) tenant isolation on every route.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      KioskAppEntity,
      KioskCatalogEntity,
      // Kiosk "full fork" Phase 1: registered so metadata + repo injection are
      // ready, but DORMANT — no route or service method reads kiosk_devices yet.
      KioskDeviceEntity,
      KioskOrderEntity,
      QueueTicketEntity,
      Screen,
    ]),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    SitesModule,
  ],
  controllers: [KioskController],
  providers: [
    KioskService,
    NoopPaymentProvider,
    PaymentProviderRegistry,
    ManualCatalogConnector,
    PosConnectorRegistry,
  ],
  exports: [KioskService],
})
export class KioskModule {}
