import { forwardRef, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LimitsModule } from '../../common/limits/limits.module';
import { StorageUsageModule } from '../../common/storage-usage/storage-usage.module';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { ScreensModule } from '../screens/screens.module';
import { WorkersModule } from '../../workers/workers.module';
import { THUMBNAIL_QUEUE } from '../../workers/thumbnail.constants';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { DesignsController } from './designs.controller';
import { DesignsService } from './designs.service';
import { Design } from './entities/design.entity';
import { DesignVersion } from './entities/design-version.entity';

@Module({
  imports: [
    // MediaAsset is registered here (not via MediaModule) so the
    // per-client cross-user media reference validator (Phase 4b) can
    // query ownership directly without taking on the entire media
    // module's worker / S3 / signer stack.
    TypeOrmModule.forFeature([Design, DesignVersion, MediaAsset]),
    BullModule.registerQueue({ name: THUMBNAIL_QUEUE }),
    LimitsModule,
    StorageUsageModule,
    forwardRef(() => ApiKeysModule),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => ScreensModule),
    WorkersModule,
  ],
  controllers: [DesignsController],
  providers: [DesignsService],
  exports: [DesignsService, TypeOrmModule],
})
export class DesignsModule {}
