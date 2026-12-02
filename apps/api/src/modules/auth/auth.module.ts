import { forwardRef, Module, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { EnvConfig } from '../../config/app.config';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { MailModule } from '../../mail/mail.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { ReferralsModule } from '../referrals/referrals.module';
import { SitesModule } from '../sites/sites.module';
import { UsersModule } from '../users/users.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SamlController } from './saml.controller';
import { SamlService } from './saml.service';
import { RefreshToken } from './entities/refresh-token.entity';
import { SamlConnection } from './entities/saml-connection.entity';
import { OAuthIdentity } from './entities/oauth-identity.entity';
import { LoginAlert } from './entities/login-alert.entity';
import { LoginAlertService } from './login-alert.service';
import { Organization } from '../organizations/entities/organization.entity';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { JwtStrategy } from './strategies/jwt.strategy';
import { SamlStrategy } from './strategies/saml.strategy';
import { OdooStrategy, isOdooStrategyEnabled } from './strategies/odoo.strategy';
import { GoogleStrategy, isGoogleStrategyEnabled } from './strategies/google.strategy';
import { GitHubStrategy, isGitHubStrategyEnabled } from './strategies/github.strategy';
import { MicrosoftStrategy, isMicrosoftStrategyEnabled } from './strategies/microsoft.strategy';
import { AppleStrategy, isAppleStrategyEnabled } from './strategies/apple.strategy';

/**
 * OdooStrategy is registered conditionally — when the customer's
 * deployment hasn't set the ODOO_OAUTH_* env vars there's no point
 * instantiating it (and `passport-oauth2` will throw at construction
 * if `clientID` is empty). The factory returns `null` when disabled,
 * which Nest treats as a no-op provider — the AuthGuard('odoo') call
 * sites then 404 cleanly because no strategy is registered.
 */
const odooStrategyProvider: Provider = {
  provide: OdooStrategy,
  inject: [ConfigService, AuthService],
  useFactory: (
    config: ConfigService<EnvConfig, true>,
    auth: AuthService,
  ): OdooStrategy | null => {
    if (!isOdooStrategyEnabled(config)) {
      return null;
    }
    return new OdooStrategy(config, auth);
  },
};

/**
 * GoogleStrategy mirrors the Odoo factory pattern — registers only
 * when GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET are both set, so SaaS
 * deployments without Google OAuth wired up don't carry a dead
 * `/auth/google` route or a non-functional "Continue with Google"
 * button on the login page.
 */
const googleStrategyProvider: Provider = {
  provide: GoogleStrategy,
  inject: [ConfigService, AuthService],
  useFactory: (
    config: ConfigService<EnvConfig, true>,
    auth: AuthService,
  ): GoogleStrategy | null => {
    if (!isGoogleStrategyEnabled(config)) {
      return null;
    }
    return new GoogleStrategy(config, auth);
  },
};

/**
 * GitHubStrategy mirrors the Odoo + Google factory pattern — registers
 * only when GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET are both set, so
 * SaaS deployments without GitHub OAuth wired up don't carry a dead
 * `/auth/github` route or a non-functional "Continue with GitHub"
 * button on the login page.
 */
const githubStrategyProvider: Provider = {
  provide: GitHubStrategy,
  inject: [ConfigService, AuthService],
  useFactory: (
    config: ConfigService<EnvConfig, true>,
    auth: AuthService,
  ): GitHubStrategy | null => {
    if (!isGitHubStrategyEnabled(config)) {
      return null;
    }
    return new GitHubStrategy(config, auth);
  },
};

/**
 * MicrosoftStrategy mirrors the Odoo + Google + GitHub factory pattern
 * — registers only when MICROSOFT_CLIENT_ID + MICROSOFT_CLIENT_SECRET
 * are both set, so SaaS deployments without Microsoft / Azure AD wired
 * up don't carry a dead `/auth/microsoft` route or a non-functional
 * "Continue with Microsoft" button on the login page.
 */
const microsoftStrategyProvider: Provider = {
  provide: MicrosoftStrategy,
  inject: [ConfigService, AuthService],
  useFactory: (
    config: ConfigService<EnvConfig, true>,
    auth: AuthService,
  ): MicrosoftStrategy | null => {
    if (!isMicrosoftStrategyEnabled(config)) {
      return null;
    }
    return new MicrosoftStrategy(config, auth);
  },
};

/**
 * AppleStrategy mirrors the factory pattern — registers only when all of
 * APPLE_CLIENT_ID + APPLE_TEAM_ID + APPLE_KEY_ID + APPLE_PRIVATE_KEY are set,
 * so deployments without "Sign in with Apple" wired up carry no dead
 * `/auth/apple` route. `passport-apple` throws at construction on an empty
 * private key, which the env-gated factory avoids.
 */
const appleStrategyProvider: Provider = {
  provide: AppleStrategy,
  inject: [ConfigService, AuthService],
  useFactory: (
    config: ConfigService<EnvConfig, true>,
    auth: AuthService,
  ): AppleStrategy | null => {
    if (!isAppleStrategyEnabled(config)) {
      return null;
    }
    return new AppleStrategy(config, auth);
  },
};

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    // `SamlConnection` is registered here (the entity lives in this
    // module). `Organization` is registered too so `SamlService` can
    // resolve an org by slug without depending on the full
    // `OrganizationsService` for that one read — OrganizationsModule
    // already exports `TypeOrmModule`, so this is a harmless re-export
    // of the same repository token.
    TypeOrmModule.forFeature([
      RefreshToken,
      SamlConnection,
      Organization,
      OAuthIdentity,
      LoginAlert,
    ]),
    forwardRef(() => UsersModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => ReferralsModule),
    // Multi-site: AuthService.register / findOrCreateOAuthUser seed the org's
    // default site in the same creation transaction. SitesModule imports
    // OrganizationsModule (which forwardRef-imports AuthModule), so wrap with
    // forwardRef to keep the module cycle resolvable.
    forwardRef(() => SitesModule),
    MailModule,
    // SecretCipher for TOTP-seed sealing at rest (totp-secret-storage.ts).
    CryptoModule,
  ],
  controllers: [AuthController, SamlController],
  providers: [
    AuthService,
    LoginAlertService,
    JwtStrategy,
    JwtAuthGuard,
    // SAML registers UNCONDITIONALLY — its configuration is per-org DB
    // data, not deployment env, so there is no env-gated factory. An
    // org without a connection simply yields a 401 from the strategy's
    // per-request config resolver rather than a missing route.
    SamlService,
    SamlStrategy,
    odooStrategyProvider,
    googleStrategyProvider,
    githubStrategyProvider,
    microsoftStrategyProvider,
    appleStrategyProvider,
  ],
  exports: [AuthService, SamlService, JwtAuthGuard, JwtStrategy, PassportModule],
})
export class AuthModule {}
