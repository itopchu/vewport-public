import {
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  Optional,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { OrgRole } from '@vewport/shared-types';
import { AuthPairCacheService } from '../../common/auth-pair/auth-pair-cache.service';
import { AuthService } from '../auth/auth.service';
import { Membership } from '../organizations/entities/membership.entity';
import { User } from './entities/user.entity';
import { PasswordHistoryService } from './password-history.service';
import { queueOrganizationMediaCleanup } from '../media/queue-organization-media-cleanup';

export interface DeleteAccountResult {
  /** Workspaces the user solely owned that were permanently deleted. */
  deletedOrganizations: number;
  /** Shared workspaces the user was removed from (membership soft-deleted). */
  leftOrganizations: number;
}

/** Workspaces blocking deletion because the user owns them but others remain. */
interface BlockedOrg {
  id: string;
  name: string;
}

/**
 * Orchestrates self-service account deletion. The chosen semantics:
 *
 *  - For every active membership the user holds we look at the rest of that
 *    workspace's active members:
 *      • nobody else  → the workspace is the user's alone and is HARD-DELETED
 *        with all its content (a single `DELETE FROM organizations` cascades
 *        every org-scoped table — verified against the live FK graph; only
 *        `signup_attributions` lacks an org FK and is cleared explicitly).
 *      • others remain AND the user is OWNER → BLOCKED. Orphaning a team's
 *        content is never done silently; the caller must transfer ownership
 *        or remove the members first. We collect every such workspace and
 *        throw a single 409 before mutating anything.
 *      • others remain and the user is NOT owner → the user simply leaves
 *        (membership soft-deleted, mirroring {@link MembersService.leaveOrg}).
 *
 *  - The user row itself is ANONYMISED, not removed: `created_by_user_id`
 *    foreign keys (api_keys NO ACTION, playlists RESTRICT) would block a hard
 *    delete, and audit/referral history must survive. PII is scrubbed, the
 *    email is freed for re-registration, credentials + 2FA are wiped and
 *    `deleted_at` is stamped so the auth layer locks the account out at once.
 *
 * Org deletes, membership leaves and the anonymisation all run in ONE
 * transaction so the account can never be left half-deleted. Token revocation
 * runs after commit (idempotent; the `deleted_at` tombstone already blocks the
 * session even if it failed to run).
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Membership)
    private readonly membershipRepo: Repository<Membership>,
    @Inject(forwardRef(() => AuthService))
    private readonly auth: AuthService,
    private readonly passwordHistory: PasswordHistoryService,
    // Auth-pair cache (SECURITY.md I-32). `@Optional()` + appended LAST for
    // positional-mock alignment; always bound in production.
    @Optional()
    private readonly authPairCache?: AuthPairCacheService,
  ) {}

  async deleteAccount(userId: string): Promise<DeleteAccountResult> {
    const memberships = await this.membershipRepo.find({
      where: { userId, isActive: true },
      relations: { organization: true },
    });

    const orgsToDelete: string[] = [];
    const membershipsToLeave: string[] = [];
    const blocked: BlockedOrg[] = [];

    for (const membership of memberships) {
      const otherActiveMembers = await this.membershipRepo.count({
        where: {
          organizationId: membership.organizationId,
          isActive: true,
          userId: Not(userId),
        },
      });

      if (otherActiveMembers === 0) {
        // The user is the only member — this workspace is theirs alone.
        orgsToDelete.push(membership.organizationId);
      } else if (membership.role === OrgRole.OWNER) {
        blocked.push({
          id: membership.organizationId,
          name: membership.organization?.name ?? membership.organizationId,
        });
      } else {
        membershipsToLeave.push(membership.id);
      }
    }

    if (blocked.length > 0) {
      throw new ConflictException({
        statusCode: 409,
        code: 'OWNER_HAS_MEMBERS',
        message:
          'Transfer ownership or remove the other members of these workspaces before deleting your account: ' +
          blocked.map((o) => o.name).join(', '),
        organizations: blocked,
      });
    }

    await this.dataSource.transaction(async (tx) => {
      for (const orgId of [...orgsToDelete].sort()) {
        // Preserve known media and pending-writer ownership before the org cascade.
        await queueOrganizationMediaCleanup(tx, orgId, userId);
        // signup_attributions is the only org-scoped table without an
        // ON DELETE CASCADE foreign key — clear it explicitly so the org
        // delete below never leaves dangling attribution rows behind.
        await tx.query(
          `DELETE FROM "signup_attributions" WHERE "organization_id" = $1`,
          [orgId],
        );
        // Cascades every other org-scoped table (screens, designs, playlists,
        // media, schedules, memberships, api_keys, webhooks, audit_log, …).
        await tx.query(`DELETE FROM "organizations" WHERE "id" = $1`, [orgId]);
      }

      if (membershipsToLeave.length > 0) {
        await tx
          .getRepository(Membership)
          .update({ id: In(membershipsToLeave) }, { isActive: false });
      }

      await this.anonymizeUser(tx, userId);
    }).catch((error: unknown) => {
      if (error instanceof HttpException) throw error;
      this.logger.error('Account deletion transaction failed', new Error('Account deletion transaction failed').stack);
      throw new ServiceUnavailableException('Account deletion could not be committed; no partial deletion was applied');
    });

    // I-32: drop the cached auth snapshot so the `deleted_at` tombstone locks
    // the account out on its very next request — this path does NOT bump
    // tokenVersion (whose DEL would otherwise cover it).
    this.authPairCache?.invalidateUser(userId);

    await this.auth.revokeAllForUser(userId, 'account-deletion');

    this.logger.warn(
      'Account ' +
        userId +
        ' deleted — ' +
        orgsToDelete.length +
        ' workspace(s) removed, ' +
        membershipsToLeave.length +
        ' membership(s) left',
    );

    return {
      deletedOrganizations: orgsToDelete.length,
      leftOrganizations: membershipsToLeave.length,
    };
  }

  /**
   * Scrub every piece of personal data from the user row and stamp the
   * tombstone. The email is rewritten to a unique, unroutable address so the
   * original is freed for re-registration; the password hash is replaced with
   * a value that is structurally not a bcrypt digest, so any future
   * `bcrypt.compare` returns false.
   */
  private async anonymizeUser(
    tx: EntityManager,
    userId: string,
  ): Promise<void> {
    const scrambled = crypto.randomBytes(24).toString('hex');
    const now = new Date();

    // Password history is personal data and must die with the account. The FK
    // is ON DELETE CASCADE, but this path TOMBSTONES the user row rather than
    // deleting it, so the cascade never fires — without this explicit purge a
    // "deleted" account would keep bcrypt digests of every recent password its
    // former owner used, defeating the scrub below. Same transaction, so the
    // history cannot outlive the anonymisation.
    await this.passwordHistory.purgeForUser(userId, tx);

    await tx.getRepository(User).update(
      { id: userId },
      {
        email: 'deleted+' + userId + '@deleted.vewport.invalid',
        passwordHash: 'deleted:' + scrambled,
        firstName: 'Deleted',
        lastName: 'User',
        avatarUrl: null,
        totpSecret: null,
        totpEnabled: false,
        totpRecoveryCodes: null,
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
        marketingConsentAt: null,
        marketingConsentSource: null,
        marketingUnsubscribedAt: now,
        lifecycleEmailPausedUntil: null,
        emailPrefs: {},
        deletedAt: now,
      },
    );
  }
}
