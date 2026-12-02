import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { PasswordHistory } from './entities/password-history.entity';

/**
 * How many retired digests are retained per user.
 *
 * N = 3, and the number is a CPU budget as much as a policy choice. Every
 * retained row costs one bcrypt comparison at cost 12 (~60ms on production
 * hardware, and measured nearer 250ms under bcryptjs here), and those
 * comparisons sit behind an authenticated endpoint where the caller chooses
 * when to spend them. `changePassword` is the worst path — it also verifies the
 * current password and hashes the new one:
 *
 *   before: verify(1) + current-vs-new(1) + history(5) + hash(1) = 8 ops
 *   after:  verify(1) +        —          + history(3) + hash(1) = 5 ops
 *
 * The dropped current-vs-new comparison is not a weakening; the caller proves
 * the same fact for free by comparing the two plaintexts it already holds (see
 * UsersController.changePassword). Lowering 5 → 3 is the policy half: it still
 * blocks the small rotation set users actually cycle through, which is where
 * essentially all of the value is, while cutting the amplification a single
 * client can aim at the API by nearly half.
 *
 * Changing this constant is safe in both directions — lowering it prunes on the
 * next write, raising it simply retains more going forward.
 */
export const PASSWORD_HISTORY_LIMIT = 3;

/**
 * Stable machine-readable code on the 400 a reuse rejection produces, so the
 * web app can localise the message instead of surfacing the API's English.
 */
export const PASSWORD_REUSED_CODE = 'PASSWORD_REUSED';

/**
 * Enforces "you cannot re-use a recent password" across every path that sets
 * one, and owns the retention of retired digests.
 *
 * Security properties this service is responsible for:
 *  - Only bcrypt digests are stored. Plaintext never reaches the repository,
 *    and nothing here can recover a password from a stored row.
 *  - Comparison is `bcrypt.compare` against each retained digest — never a
 *    string equality on hashes, which would silently fail against per-hash
 *    salts.
 *  - It FAILS CLOSED: if the history cannot be read, the password-set path is
 *    refused rather than allowed through unchecked.
 *  - It runs ONLY on password-set paths. Login never touches it — that would
 *    multiply every sign-in by N bcrypt operations.
 */
@Injectable()
export class PasswordHistoryService {
  private readonly logger = new Logger(PasswordHistoryService.name);

  constructor(
    @InjectRepository(PasswordHistory)
    private readonly repo: Repository<PasswordHistory>,
  ) {}

  /**
   * Reject `newPassword` when it matches the account's CURRENT password or any
   * retained historical digest.
   *
   * `currentHash` is passed in rather than re-read so the caller's already-
   * loaded user row is the single source of truth for "current" (and so this
   * service never needs a User repository). Pass `null` only when the account
   * provably has no meaningful current password.
   *
   * @throws BadRequestException  the password matches a current/retained digest
   * @throws ServiceUnavailableException  history could not be read (fail closed)
   */
  async assertNotReused(
    userId: string,
    newPassword: string,
    currentHash: string | null,
  ): Promise<void> {
    // Cheapest and by far the likeliest hit first: the password they already
    // have. This also covers users with an empty history (every account, until
    // its first change after this feature ships).
    if (currentHash && (await this.matches(newPassword, currentHash, userId))) {
      this.rejectReuse(userId, 'current password');
    }

    let retained: PasswordHistory[];
    try {
      retained = await this.repo.find({
        where: { userId },
        order: { createdAt: 'DESC', id: 'DESC' },
        take: PASSWORD_HISTORY_LIMIT,
      });
    } catch (error: unknown) {
      // FAIL CLOSED. An unreadable history means the reuse check did not run;
      // allowing the write anyway would silently reopen the exact gap this
      // service exists to close.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        `Password history lookup failed for user ${userId}; refusing the password change (fail closed)`,
        err.stack,
      );
      throw new ServiceUnavailableException(
        'Could not verify the password against your account history. Please try again.',
      );
    }

    for (const entry of retained) {
      if (await this.matches(newPassword, entry.passwordHash, userId)) {
        this.rejectReuse(userId, `history entry ${entry.id}`);
      }
    }
  }

  /**
   * Retire `previousHash` into the history and prune back to
   * PASSWORD_HISTORY_LIMIT. Call AFTER the new password has been persisted,
   * passing the hash that was just replaced.
   *
   * Accepts an optional EntityManager so a caller that changes the password
   * inside a transaction records the retired digest in the SAME transaction.
   *
   * FAILURE POLICY DEPENDS ON THE CALLER, and the difference is not cosmetic:
   *
   *  - WITH a manager (transactional): the error is RE-THROWN. Postgres aborts
   *    the whole transaction on the first failed statement — every later
   *    statement returns "current transaction is aborted" and COMMIT silently
   *    degrades to ROLLBACK. Swallowing here therefore did not "keep the
   *    password change that already succeeded"; it discarded it, and returned
   *    success to a user whose password had NOT changed. Propagating is what
   *    makes the outcome match what the user is told: either both writes land
   *    or the request fails.
   *  - WITHOUT a manager (standalone): the error is logged and swallowed. There
   *    is no transaction to poison and the credential write already committed
   *    independently, so failing the request would tell the user their password
   *    did not change when it did. The cost is one missed future reuse check —
   *    strictly no worse than the behaviour before this service existed.
   *
   * Never widen the swallow back over the transactional path.
   */
  async recordPrevious(
    userId: string,
    previousHash: string,
    manager?: EntityManager,
  ): Promise<void> {
    const repo = manager ? manager.getRepository(PasswordHistory) : this.repo;
    try {
      await repo.save(repo.create({ userId, passwordHash: previousHash }));

      const all = await repo.find({
        where: { userId },
        order: { createdAt: 'DESC', id: 'DESC' },
        select: { id: true },
      });
      const stale = all.slice(PASSWORD_HISTORY_LIMIT).map((row) => row.id);
      if (stale.length > 0) {
        await repo.delete({ id: In(stale) });
      }
      this.logger.log(
        `Recorded a retired password digest for user ${userId}; ` +
          `retained ${Math.min(all.length, PASSWORD_HISTORY_LIMIT)}, pruned ${stale.length}`,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (manager) {
        this.logger.error(
          `Failed to record password history for user ${userId} inside the caller's transaction; ` +
            `propagating so the password write rolls back visibly instead of silently`,
          err.stack,
        );
        throw err;
      }
      this.logger.error(
        `Failed to record password history for user ${userId}; the password change itself succeeded`,
        err.stack,
      );
    }
  }

  /**
   * Drop every retained digest for a user.
   *
   * Account deletion ANONYMISES the user row rather than removing it, so the
   * ON DELETE CASCADE never fires on that path — without this, a tombstoned
   * account would keep bcrypt digests of the real passwords its former owner
   * used, which is exactly the personal data the anonymisation exists to
   * destroy. Called inside the deletion transaction.
   */
  async purgeForUser(userId: string, manager?: EntityManager): Promise<void> {
    const repo = manager ? manager.getRepository(PasswordHistory) : this.repo;
    const result = await repo.delete({ userId });
    this.logger.log(
      `Purged ${result.affected ?? 0} password history rows for user ${userId}`,
    );
  }

  /**
   * `bcrypt.compare` with a per-row failure boundary.
   *
   * A structurally invalid stored digest (e.g. the `deleted:<random>` sentinel
   * the anonymisation path writes) is NOT a password anyone can present, so a
   * comparison error against one row is treated as "no match" and logged —
   * scoping it this narrowly keeps one corrupt row from permanently locking a
   * user out of changing their password. This is deliberately narrower than the
   * fail-closed behaviour on a DB read failure, where the check as a whole did
   * not run.
   */
  private async matches(
    plaintext: string,
    hash: string,
    userId: string,
  ): Promise<boolean> {
    try {
      return await bcrypt.compare(plaintext, hash);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        `Skipped an unusable password digest while checking reuse for user ${userId}: ${err.message}`,
      );
      return false;
    }
  }

  /**
   * The rejection is identical no matter WHICH digest matched — the user is
   * never told whether they hit their current password or how far back the
   * match was, which would leak the shape of their password rotation. The
   * reason is logged server-side only.
   */
  private rejectReuse(userId: string, matched: string): never {
    this.logger.warn(
      `Password set rejected for user ${userId}: matches ${matched}`,
    );
    throw new BadRequestException({
      statusCode: 400,
      code: PASSWORD_REUSED_CODE,
      message:
        'This password was used recently on this account. Choose a password you have not used before.',
    });
  }
}
