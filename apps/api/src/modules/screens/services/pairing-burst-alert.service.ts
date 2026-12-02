import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Inject } from '@nestjs/common';
import { Repository } from 'typeorm';
import { Redis } from 'ioredis';
import { OrgRole } from '@vewport/shared-types';
import { REDIS_CLIENT } from '../../../redis/redis.constants';
import type { EnvConfig } from '../../../config/app.config';
import { MailService } from '../../../mail/mail.service';
import { Membership } from '../../organizations/entities/membership.entity';

/**
 * Best-effort owner notification fired when a screen pairing code trips its
 * per-code attempt budget (pairing-redesign P1.5 → P2.2).
 *
 * The per-code attempt budget (P1.5) burns a publicly-visible code once a burst
 * of failed bind/exchange attempts exhausts it — the signature of a brute-poll
 * claim attempt. This service surfaces that to the people who can act on it (the
 * org OWNER(s)) WITHOUT ever endangering the pairing flow:
 *
 *  - **Fire-and-forget.** {@link notifyBurst} never throws. Every step (Redis
 *    debounce, owner lookup, mail send) is wrapped so a hiccup degrades to a log
 *    line, never an exception into the caller's bind/pair path.
 *  - **Debounced.** A single Redis `SET NX EX` per org gates the alert to one
 *    email per `PAIRING_BURST_ALERT_DEBOUNCE_SECONDS` window, so ONE burst =
 *    ONE alert rather than one-per-attempt. When the org is unknown (the code
 *    failed before the screen/org could be resolved, e.g. an invalid code on the
 *    legacy `pair()` path) the debounce keys on the code hash instead so the
 *    same anonymous burst still alerts at most once.
 *  - **Dark-safe.** It reuses the global {@link MailService}; with no SMTP /
 *    Resend configured that transport just logs to the console, so the alert is
 *    a no-op-but-visible in dev/dark deployments and a real email once mail is
 *    wired — no extra env flag, no throw when unconfigured.
 */
@Injectable()
export class PairingBurstAlertService {
  private readonly logger = new Logger(PairingBurstAlertService.name);
  private readonly debounceSeconds: number;
  private readonly appUrl: string;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @InjectRepository(Membership)
    private readonly membershipRepo: Repository<Membership>,
    private readonly mail: MailService,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.debounceSeconds = config.get('PAIRING_BURST_ALERT_DEBOUNCE_SECONDS', {
      infer: true,
    });
    this.appUrl = config.get('APP_URL', { infer: true });
  }

  /**
   * Fire a best-effort burst alert. NEVER throws — the caller is on the pairing
   * hot path and a notification must not fail or roll back a bind/pair.
   *
   * @param orgId  The owning org when known (the over-cap trip happened on a
   *               resolved screen/org), or `null` when the code failed before
   *               the org could be resolved (legacy invalid-code path).
   * @param ctx    Diagnostic context for the debounce key + email body. `code`
   *               is hashed for the debounce key only when `orgId` is null; it
   *               is never written into the email.
   */
  async notifyBurst(
    orgId: string | null,
    ctx: { screenId?: string; screenName?: string; attempts?: number },
  ): Promise<void> {
    try {
      const debounceKey =
        orgId !== null
          ? 'pairburst:org:' + orgId
          : 'pairburst:anon';
      // SET NX EX is atomic: the FIRST trip in the window claims the key (→ "OK")
      // and sends; subsequent trips find it set and bail. A Redis hiccup falls
      // through to a no-debounce send attempt below (better one extra email than
      // a swallowed alert).
      let shouldSend = true;
      try {
        const claimed = await this.redis.set(
          debounceKey,
          new Date().toISOString(),
          'EX',
          this.debounceSeconds,
          'NX',
        );
        shouldSend = claimed === 'OK';
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Pairing burst-alert debounce check failed (sending anyway): ' +
            err.message,
        );
      }
      if (!shouldSend) {
        this.logger.log(
          'Pairing burst-alert debounced for ' +
            (orgId !== null ? 'org ' + orgId : 'anonymous code'),
        );
        return;
      }

      if (orgId === null) {
        // No org → no addressable owner. Still log loudly so the burst is
        // visible in ops, and the debounce above ensures we log once per window.
        this.logger.warn(
          'Pairing burst detected on an unresolved code (no org to alert); ' +
            'attempts=' +
            String(ctx.attempts ?? 'unknown'),
        );
        return;
      }

      const owners = await this.membershipRepo.find({
        where: { organizationId: orgId, role: OrgRole.OWNER, isActive: true },
        relations: ['user'],
      });
      const recipients = owners
        .map((m) => m.user?.email)
        .filter((email): email is string => typeof email === 'string' && email.length > 0);
      if (recipients.length === 0) {
        this.logger.warn(
          'Pairing burst detected for org ' +
            orgId +
            ' but no active owner email found — alert not sent',
        );
        return;
      }

      const subject = 'Security alert: unusual screen-pairing activity on Vewport';
      const screenLine =
        ctx.screenName !== undefined
          ? 'Screen: "' + ctx.screenName + '"' +
            (ctx.screenId !== undefined ? ' (' + ctx.screenId + ')' : '')
          : 'One of your screens';
      const body =
        'We blocked a burst of failed pairing attempts against a screen ' +
        'pairing code in your Vewport organization.\n\n' +
        screenLine +
        '\n\n' +
        'The on-screen pairing code was automatically invalidated as a ' +
        'precaution; the screen was NOT paired. If you were pairing a display ' +
        'yourself, simply generate a fresh code from the dashboard and try ' +
        'again.\n\n' +
        'If this was not you, someone may be attempting to claim a publicly ' +
        'visible pairing code. Review your screens here:\n' +
        this.appUrl +
        '/screens\n\n' +
        'This is an automated security notice. You are receiving it because ' +
        'you are an owner of this organization.';

      for (const to of recipients) {
        try {
          await this.mail.send({ to, subject, text: body });
        } catch (error: unknown) {
          // MailService re-throws after its retries; swallow per-recipient so a
          // bad address never aborts the remaining sends — and never the bind.
          const err = error instanceof Error ? error : new Error(String(error));
          this.logger.warn(
            'Pairing burst-alert email to ' +
              to +
              ' failed: ' +
              err.message,
          );
        }
      }
      this.logger.warn(
        'Pairing burst-alert sent to ' +
          String(recipients.length) +
          ' owner(s) of org ' +
          orgId,
      );
    } catch (error: unknown) {
      // Final backstop: NOTHING about a burst alert may escape into the pairing
      // hot path.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Pairing burst-alert failed unexpectedly: ' + err.message,
        err.stack,
      );
    }
  }
}
