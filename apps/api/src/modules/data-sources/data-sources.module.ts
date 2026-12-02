import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { DataSourcesController } from './data-sources.controller';
import { DataSourcesService } from './data-sources.service';
import { DataSource } from './entities/data-source.entity';

/**
 * P1c managed-auth — the saved data-source registry. CryptoModule provides
 * SecretCipher for at-rest secret encryption; Auth/Organizations supply the
 * shared JWT/tenant/role guards. Exports the service so the widgets module can
 * resolve a `dataSourceId` (with the decrypted auth header) inside the proxy.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([DataSource]),
    CryptoModule,
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
  ],
  controllers: [DataSourcesController],
  providers: [DataSourcesService],
  exports: [DataSourcesService],
})
export class DataSourcesModule {}
