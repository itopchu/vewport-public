import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { PlatformAuditModule } from '../admin/platform-audit.module';
import { AdminUser } from './entities/admin-user.entity';
import { AdminRefreshToken } from './entities/admin-refresh-token.entity';
import { AdminAuthService } from './admin-auth.service';
import { AdminAuthController } from './admin-auth.controller';
import { AdminJwtStrategy } from './strategies/admin-jwt.strategy';
import { AdminAuthGuard } from './guards/admin-auth.guard';
import { CfAccessGuard } from './guards/cf-access.guard';
import { AdminProxyGuard } from './guards/admin-proxy.guard';
import { RequireActivatedTotpGuard } from './guards/require-activated-totp.guard';

/**
 * The SEPARATE platform-admin identity (admin.vewport.com). Self-contained:
 * its own tables, its own passport strategy (`admin-jwt`), its own guards.
 * Exports the service + both guards so AdminModule (the data/moderation
 * controllers) can gate its routes with `AdminAuthGuard` (+ optional
 * `CfAccessGuard`) without re-providing them.
 */
@Module({
  imports: [
    PassportModule,
    TypeOrmModule.forFeature([AdminUser, AdminRefreshToken]),
    PlatformAuditModule,
    // SecretCipher for TOTP-seed sealing at rest (totp-secret-storage.ts).
    CryptoModule,
  ],
  controllers: [AdminAuthController],
  providers: [
    AdminAuthService,
    AdminJwtStrategy,
    AdminAuthGuard,
    CfAccessGuard,
    AdminProxyGuard,
    RequireActivatedTotpGuard,
  ],
  exports: [
    AdminAuthService,
    AdminAuthGuard,
    CfAccessGuard,
    AdminProxyGuard,
    RequireActivatedTotpGuard,
  ],
})
export class AdminAuthModule {}
