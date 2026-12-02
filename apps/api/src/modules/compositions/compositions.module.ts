import { forwardRef, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WorkersModule } from '../../workers/workers.module';
import { THUMBNAIL_QUEUE } from '../../workers/thumbnail.constants';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { PlaylistsModule } from '../playlists/playlists.module';
import { Design } from '../designs/entities/design.entity';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { StreamConnection } from '../media/entities/stream-connection.entity';
import { MediaTokenService } from '../media/services/media-token.service';
import { MediaUrlSigner } from '../media/services/media-url-signer.service';
import { PlayerHlsUrlSigner } from '../media/services/player-hls-url-signer.service';
import { StreamAuthResolver } from '../media/services/stream-auth-resolver.service';
import { CompositionsController } from './compositions.controller';
import { CompositionsService } from './compositions.service';
import { Composition } from './entities/composition.entity';

@Module({
  imports: [
    // Design + MediaAsset + StreamConnection are registered here (read-only)
    // so the placement-reference validator + player resolver can read
    // referenced content + a stream's auth connection, without taking on the
    // designs / media modules' worker / S3 / signer stacks.
    TypeOrmModule.forFeature([Composition, Design, MediaAsset, StreamConnection]),
    // Thumbnail pipeline: register the `thumbnail-gen` producer queue and
    // import WorkersModule (which hosts the ThumbnailProcessor + storage
    // binding), mirroring how DesignsModule wires its thumbnail jobs.
    BullModule.registerQueue({ name: THUMBNAIL_QUEUE }),
    WorkersModule,
    // SecretCipher (for StreamAuthResolver) — decrypts a stream's secret
    // server-side at player-resolve time.
    CryptoModule,
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    // Phase 6b live binding: CompositionsService delegates the
    // composition→playlist→screen fan-out to PlaylistsService (which
    // owns the playlist→screen emit). PlaylistsModule already imports
    // CompositionsModule, so this closes a standard 2-way forwardRef.
    forwardRef(() => PlaylistsModule),
  ],
  controllers: [CompositionsController],
  // StreamAuthResolver, MediaUrlSigner, MediaTokenService and
  // PlayerHlsUrlSigner are thin, stateless helpers (depend only on
  // SecretCipher / MEDIA_STORAGE / ConfigService); providing them locally
  // avoids importing the whole MediaModule (and its queue stack) here.
  // MEDIA_STORAGE is provided by WorkersModule (already imported above);
  // ConfigService is global. MediaTokenService is required because
  // MediaUrlSigner injects it.
  providers: [
    CompositionsService,
    StreamAuthResolver,
    MediaTokenService,
    MediaUrlSigner,
    PlayerHlsUrlSigner,
  ],
  exports: [CompositionsService, TypeOrmModule],
})
export class CompositionsModule {}
