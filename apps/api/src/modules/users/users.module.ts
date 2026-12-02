import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthPairModule } from '../../common/auth-pair/auth-pair.module';
import { AuthModule } from '../auth/auth.module';
import { Membership } from '../organizations/entities/membership.entity';
import { AccountDeletionService } from './account-deletion.service';
import { PasswordHistory } from './entities/password-history.entity';
import { User } from './entities/user.entity';
import { PasswordHistoryService } from './password-history.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, Membership, PasswordHistory]),
    forwardRef(() => AuthModule),
    // Auth-pair cache (SECURITY.md I-32): UsersService serves the JwtStrategy
    // user half and DELs it on token-version bumps / bans; account deletion
    // DELs it on soft-delete.
    AuthPairModule,
  ],
  controllers: [UsersController],
  providers: [UsersService, AccountDeletionService, PasswordHistoryService],
  // `PasswordHistoryService` is exported because AuthService owns two of the
  // four password-set paths (reset-password, accept-invitation) and must run
  // the same reuse check the two UsersController paths do.
  exports: [UsersService, PasswordHistoryService, TypeOrmModule],
})
export class UsersModule {}
