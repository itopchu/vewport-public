import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { MediaModule } from '../media/media.module';
import { CanvaController } from './canva.controller';
import { CanvaService } from './canva.service';
import { CanvaConnection } from './entities/canva-connection.entity';

/**
 * P1a — Canva Connect bridge. Env-gated/dark (no CANVA_CLIENT_ID ⇒ every write
 * path returns a clean "not configured" state). Imports MediaModule to reuse
 * `MediaService.importFromUrl` (the design export lands as a normal media
 * asset), CryptoModule for at-rest token encryption (SecretCipher), and the
 * Auth/Organizations modules for the shared JWT/tenant/role guards.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([CanvaConnection]),
    CryptoModule,
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => MediaModule),
  ],
  controllers: [CanvaController],
  providers: [CanvaService],
  exports: [CanvaService],
})
export class CanvaModule {}
