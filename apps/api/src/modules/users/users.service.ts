import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, QueryFailedError, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { SystemRole } from '@vewport/shared-types';
import {
  AuthPairCacheService,
  type AuthUserSnapshot,
} from '../../common/auth-pair/auth-pair-cache.service';
import { User } from './entities/user.entity';
import { PasswordHistoryService } from './password-history.service';

export interface CreateUserInput {
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  systemRole?: SystemRole;
}

/**
 * The minimal slice of a user row needed to decide whether a live session is
 * still valid — exactly the three columns `JwtStrategy.validate` consults
 * (`deletedAt`, `disabledAt`, `tokenVersion`). Deliberately carries NO
 * credential material (no `passwordHash`, no token hashes) so a revocation
 * check can never become a channel for leaking secrets.
 *
 * Internal to the api process (service → gateway); it is not a cross-boundary
 * wire contract, so it lives here rather than in `@vewport/shared-types`.
 */
export interface UserAuthState {
  id: string;
  deletedAt: Date | null;
  disabledAt: Date | null;
  tokenVersion: number;
}

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const EMAIL_VERIFICATION_TOKEN_BYTES = 32;

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private readonly repo: Repository<User>,
    // Auth-pair cache (SECURITY.md I-32). `@Optional()` + appended LAST so the
    // positional constructor mocks in existing unit tests stay aligned; always
    // bound in production (UsersModule imports AuthPairModule).
    @Optional()
    private readonly authPairCache?: AuthPairCacheService,
  ) {}

  async findById(id: string): Promise<User> {
    const user = await this.repo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  /**
   * Per-request auth lookup for `JwtStrategy.validate` — SECURITY.md I-32.
   *
   * Serves the minimal user slice the strategy consumes from the auth-pair
   * cache (30s hard TTL) and falls open to {@link findById} on a miss or any
   * Redis fault. Semantics contract: the snapshot yields exactly the same
   * accept/reject decision as the DB row would, except that a revocation
   * write (token-version bump, ban, soft-delete) may lag up to 30s — and each
   * of those writes also DELs the entry ({@link bumpTokenVersion},
   * {@link setDisabled}, `AccountDeletionService.deleteAccount`), so common
   * revocations stay near-immediate. A missing user is NEVER cached — this
   * path throws `NotFoundException` exactly like `findById`. ONLY the JWT
   * guard path may use this method; every other caller needs the fresh row.
   */
  async findByIdForAuth(id: string): Promise<AuthUserSnapshot> {
    const cached = await this.authPairCache?.getUser(id);
    if (cached) {
      return cached;
    }
    const user = await this.findById(id);
    const snapshot: AuthUserSnapshot = {
      id: user.id,
      email: user.email,
      systemRole: user.systemRole,
      mustSetPassword: user.mustSetPassword,
      emailVerified: user.emailVerified,
      deletedAt: user.deletedAt ? user.deletedAt.toISOString() : null,
      disabledAt: user.disabledAt ? user.disabledAt.toISOString() : null,
      tokenVersion: user.tokenVersion ?? 0,
    };
    this.authPairCache?.setUser(id, snapshot);
    return snapshot;
  }

  /**
   * Batch revocation lookup — resolves the {@link UserAuthState} of many users
   * in ONE query. Exists so a long-lived channel (the dashboard WebSocket
   * sweep) can re-check every connected session without issuing one query per
   * socket per tick: callers de-duplicate by `userId` and hand the distinct set
   * here.
   *
   * Ids with no matching row are simply ABSENT from the returned map — the
   * caller must treat a missing entry as "revoked" (fail closed), never as
   * "unchanged". Errors are propagated so the caller can decide the failure
   * policy; this method never swallows a DB fault into an empty map, because an
   * empty map means "every one of these users is gone".
   */
  async findAuthStateByIds(ids: string[]): Promise<Map<string, UserAuthState>> {
    const distinct = Array.from(new Set(ids.filter((id) => id.length > 0)));
    if (distinct.length === 0) {
      return new Map<string, UserAuthState>();
    }
    const rows = await this.repo.find({
      where: { id: In(distinct) },
      select: {
        id: true,
        deletedAt: true,
        disabledAt: true,
        tokenVersion: true,
      },
    });
    return new Map(
      rows.map((row): [string, UserAuthState] => [
        row.id,
        {
          id: row.id,
          deletedAt: row.deletedAt,
          disabledAt: row.disabledAt,
          tokenVersion: row.tokenVersion ?? 0,
        },
      ]),
    );
  }

  findByEmail(email: string): Promise<User | null> {
    return this.repo.findOne({ where: { email: email.toLowerCase() } });
  }

  async create(input: CreateUserInput): Promise<User> {
    const user = this.repo.create({
      email: input.email.toLowerCase(),
      passwordHash: input.passwordHash,
      firstName: input.firstName,
      lastName: input.lastName,
      systemRole: input.systemRole ?? SystemRole.USER,
      emailVerified: false,
    });
    try {
      const saved = await this.repo.save(user);
      this.logger.log(`Created user ${saved.id} (${saved.email})`);
      return saved;
    } catch (error: unknown) {
      if (error instanceof QueryFailedError && error.message.toLowerCase().includes('duplicate')) {
        throw new ConflictException('A user with this email already exists');
      }
      throw error;
    }
  }

  async updateLastLogin(userId: string): Promise<void> {
    await this.repo.update({ id: userId }, { lastLoginAt: new Date() });
  }

  async updateProfile(
    userId: string,
    patch: { firstName?: string; lastName?: string; avatarUrl?: string | null },
  ): Promise<User> {
    const updates: {
      firstName?: string;
      lastName?: string;
      avatarUrl?: string | null;
    } = {};
    if (patch.firstName !== undefined) {
      updates.firstName = patch.firstName;
    }
    if (patch.lastName !== undefined) {
      updates.lastName = patch.lastName;
    }
    if (patch.avatarUrl !== undefined) {
      updates.avatarUrl = patch.avatarUrl;
    }
    await this.repo.update({ id: userId }, updates);
    this.logger.log(
      `Profile updated for user ${userId} (fields: ${Object.keys(updates).join(', ')})`,
    );
    return this.findById(userId);
  }

  async markEmailVerified(userId: string): Promise<void> {
    await this.repo.update({ id: userId }, { emailVerified: true });
    // I-32 / ADR 196: emailVerified is a cached snapshot field consumed by
    // TenantGuard — lift the mutation gate on the next request, not after TTL.
    this.authPairCache?.invalidateUser(userId);
    this.logger.log(`Email marked verified for user ${userId}`);
  }

  // ---------------- Platform admin (super-admin console) ----------------

  async countBySystemRole(role: SystemRole): Promise<number> {
    return this.repo.count({ where: { systemRole: role } });
  }

  async setSystemRole(userId: string, role: SystemRole): Promise<void> {
    await this.repo.update({ id: userId }, { systemRole: role });
    // I-32: systemRole is a cached, privilege-bearing snapshot field
    // (SystemRoleGuard + cross-org isSuperAdmin scoping) — a demotion must
    // not linger for the TTL window.
    this.authPairCache?.invalidateUser(userId);
    this.logger.warn(`System role for user ${userId} set to ${role}`);
  }

  async issueEmailVerificationToken(userId: string): Promise<string> {
    const user = await this.findById(userId);
    if (user.emailVerified) {
      throw new BadRequestException('Email is already verified');
    }

    const rawToken = crypto
      .randomBytes(EMAIL_VERIFICATION_TOKEN_BYTES)
      .toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS);

    await this.repo.update(
      { id: userId },
      {
        emailVerificationTokenHash: tokenHash,
        emailVerificationExpiresAt: expiresAt,
      },
    );
    this.logger.log(
      `Email verification token issued for user ${userId} (expires ${expiresAt.toISOString()})`,
    );
    return rawToken;
  }

  async consumeEmailVerificationToken(rawToken: string): Promise<User> {
    const tokenHash = sha256Hex(rawToken);
    const user = await this.repo.findOne({
      where: { emailVerificationTokenHash: tokenHash },
    });
    if (!user) {
      throw new UnauthorizedException('Verification token is invalid or expired');
    }
    if (user.emailVerified) {
      throw new UnauthorizedException('Verification token is invalid or expired');
    }
    if (
      !user.emailVerificationExpiresAt ||
      user.emailVerificationExpiresAt.getTime() <= Date.now()
    ) {
      throw new UnauthorizedException('Verification token is invalid or expired');
    }

    await this.repo.update(
      { id: user.id },
      {
        emailVerified: true,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      },
    );
    // I-32 / ADR 196: emailVerified is a cached snapshot field consumed by
    // TenantGuard — lift the mutation gate on the next request, not after TTL.
    this.authPairCache?.invalidateUser(user.id);
    this.logger.log(`Email verified for user ${user.id} (${user.email})`);
    return this.findById(user.id);
  }

  /**
   * ADR 182 — record the user's last-active org (a UI hint for the
   * multi-workspace chooser). Caller MUST have verified the active membership
   * first; this method only persists the pointer and confers no access.
   */
  async setLastActiveOrg(userId: string, organizationId: string): Promise<void> {
    await this.repo.update({ id: userId }, { lastActiveOrgId: organizationId });
    this.logger.log(
      `Last-active org for user ${userId} set to ${organizationId}`,
    );
  }

  async setPassword(userId: string, passwordHash: string): Promise<void> {
    await this.repo.update(
      { id: userId },
      {
        passwordHash,
        // A human chose this one — see `User.passwordSetAt`.
        passwordSetAt: new Date(),
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
      },
    );
    this.logger.log(`Password updated for user ${userId}`);
  }

  /**
   * Change a human-chosen password AND retire the digest it replaced in ONE
   * transaction.
   *
   * Doing the credential UPDATE and the history INSERT as two separate awaited
   * calls (the old change-password flow) left a window: if the history write
   * failed, the new password was already durable but its predecessor was never
   * retired — so the account could immediately "change" back to the password it
   * had just moved off, defeating the reuse check. Wrapping both in the User
   * repo's own `EntityManager.transaction` makes it all-or-nothing;
   * `recordPrevious` re-throws inside a transaction (see its docblock), so a
   * failed history write rolls the credential change back visibly instead of
   * reporting success on a half-applied change. The retired digest is the hash
   * being REPLACED, so it is read before the UPDATE overwrites it.
   */
  async setPasswordAndRetire(
    userId: string,
    newHash: string,
    previousHash: string,
    history: PasswordHistoryService,
  ): Promise<void> {
    await this.repo.manager.transaction(async (tx) => {
      await tx.getRepository(User).update(
        { id: userId },
        {
          passwordHash: newHash,
          passwordSetAt: new Date(),
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
        },
      );
      await history.recordPrevious(userId, previousHash, tx);
    });
    this.logger.log(`Password updated (with history retired) for user ${userId}`);
  }

  /**
   * Atomically advance the account's session generation. Every outstanding
   * access token (which embeds the prior `tokenVersion`) is rejected on its next
   * request — the access-token half of session revocation. Paired with
   * `revokeAllForUser` (refresh tokens) on credential-change events.
   */
  async bumpTokenVersion(userId: string): Promise<void> {
    await this.repo.increment({ id: userId }, 'tokenVersion', 1);
    // I-32: drop the cached auth snapshot so outstanding access tokens fail
    // on their NEXT request, not up to 30s later (TTL is the backstop).
    this.authPairCache?.invalidateUser(userId);
    this.logger.log(`Token version bumped for user ${userId} (sessions invalidated)`);
  }

  /**
   * Globally ban or reinstate a user (platform-staff governance). On ban the
   * caller is expected to ALSO revoke the user's live sessions (refresh tokens
   * + token version) so the lockout is immediate; this method only owns the
   * persistent `disabled_at`/`disabled_reason` columns. Returns the fresh row.
   */
  async setDisabled(
    userId: string,
    disabled: boolean,
    reason: string | null,
  ): Promise<User> {
    await this.repo.update(
      { id: userId },
      {
        disabledAt: disabled ? new Date() : null,
        disabledReason: disabled ? reason : null,
      },
    );
    // I-32: both directions — a ban must lock out on the next request, and a
    // reinstatement must not stay blocked behind a stale tombstone snapshot.
    this.authPairCache?.invalidateUser(userId);
    this.logger.warn(
      (disabled ? 'Disabled (banned)' : 'Re-enabled') + ' user ' + userId,
    );
    return this.findById(userId);
  }

  /**
   * Hand an UNCLAIMED account (one whose `passwordSetAt` is NULL, so its only
   * password is a placeholder nobody has ever seen) to the federated identity
   * that just proved ownership of its email address.
   *
   * Called from `AuthService.findOrCreateOAuthUser` and correct ONLY under that
   * precondition — the caller checks it. The IdP's verified claim becomes the
   * row's mailbox proof, and `mustSetPassword` is raised so the placeholder
   * hash cannot go on standing in for a real credential.
   */
  async adoptUnclaimedAccountForOAuth(userId: string): Promise<void> {
    await this.repo.update(
      { id: userId },
      {
        emailVerified: true,
        mustSetPassword: true,
      },
    );
    // I-32: mustSetPassword is a cached snapshot field consumed by
    // TenantGuard — keep the raised gate in lockstep with the DB.
    this.authPairCache?.invalidateUser(userId);
    this.logger.log(
      `Unclaimed account ${userId} adopted via verified OAuth email; must set a password`,
    );
  }

  /**
   * Set the FIRST local password for a federated account and clear the
   * `mustSetPassword` gate in one write, so the account stops being
   * "OAuth-only". Used by the post-OAuth /set-password flow.
   */
  async setInitialPassword(userId: string, passwordHash: string): Promise<void> {
    await this.repo.update(
      { id: userId },
      {
        passwordHash,
        mustSetPassword: false,
        // The federated account stops being "placeholder hash only" here — see
        // `User.passwordSetAt`.
        passwordSetAt: new Date(),
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
      },
    );
    // I-32: the set-password request itself warms the cache via JwtStrategy,
    // so WITHOUT this DEL the stale mustSetPassword=true snapshot would keep
    // TenantGuard 403ing every mutation (PASSWORD_REQUIRED) for up to the
    // full TTL — deterministically, right at the first-run OAuth moment.
    this.authPairCache?.invalidateUser(userId);
    this.logger.log(`Initial password set for user ${userId}; mustSetPassword cleared`);
  }

  /**
   * Persist a freshly-minted TOTP seed. `sealedSecret` must already be the
   * SecretCipher `v1:` envelope (callers seal via `sealTotpSecret`) — this
   * write path never receives, and must never store, a plaintext seed.
   */
  async setTotpSecret(
    userId: string,
    sealedSecret: string,
    recoveryCodes: Array<{ hash: string; usedAt: string | null }>,
  ): Promise<void> {
    await this.repo.update(
      { id: userId },
      { totpSecret: sealedSecret, totpEnabled: false, totpRecoveryCodes: recoveryCodes },
    );
  }

  async setTotpEnabled(userId: string, enabled: boolean): Promise<void> {
    await this.repo.update({ id: userId }, { totpEnabled: enabled });
  }

  async setTotpRecoveryCodes(
    userId: string,
    recoveryCodes: Array<{ hash: string; usedAt: string | null }>,
  ): Promise<void> {
    await this.repo.update({ id: userId }, { totpRecoveryCodes: recoveryCodes });
  }

  /**
   * Atomically consume ONE unused recovery code, identified by its hash.
   * Returns true if this call is the one that burned it, false if it was
   * already used or not found.
   *
   * A pessimistic row lock is the whole point: `completeTotpRecovery` used to
   * read the codes, mark one used in JS, and write the array back — so two
   * concurrent recovery logins (each from its OWN challenge, so the challenge
   * single-use guard does not stop them) both read the same unused code, both
   * marked it, and both got a session, spending one code twice. Serializing on
   * the row means the second transaction re-reads the codes AFTER the first
   * commits, sees `usedAt` set, and returns false.
   */
  async consumeRecoveryCode(userId: string, codeHash: string): Promise<boolean> {
    return this.repo.manager.transaction(async (tx) => {
      const locked = await tx.findOne(User, {
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });
      const codes = locked?.totpRecoveryCodes ?? [];
      const match = codes.find((c) => c.hash === codeHash && c.usedAt === null);
      if (!locked || !match) return false;
      match.usedAt = new Date().toISOString();
      locked.totpRecoveryCodes = codes;
      await tx.save(User, locked);
      return true;
    });
  }

  async clearTotp(userId: string): Promise<void> {
    await this.repo.update(
      { id: userId },
      { totpSecret: null, totpEnabled: false, totpRecoveryCodes: null },
    );
    this.logger.log(`TOTP cleared for user ${userId}`);
  }

  async setPasswordResetToken(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void> {
    await this.repo.update(
      { id: userId },
      { passwordResetTokenHash: tokenHash, passwordResetExpiresAt: expiresAt },
    );
  }

  async clearPasswordResetToken(userId: string): Promise<void> {
    await this.repo.update(
      { id: userId },
      { passwordResetTokenHash: null, passwordResetExpiresAt: null },
    );
  }
}
