import {
  Injectable,
  InternalServerErrorException,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
import * as nodemailer from 'nodemailer';
import type { Transporter, SendMailOptions } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import { Resend } from 'resend';
import { Agent, fetch as boundedFetch } from 'undici';
import type { EnvConfig } from '../config/app.config';
import { renderMailHtml } from './mail.templates';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /**
   * Extra SMTP/ESP headers. Lifecycle/marketing email sets `List-Unsubscribe`
   * + `List-Unsubscribe-Post` here (RFC 8058 one-click). Transactional email
   * leaves it undefined.
   */
  headers?: Record<string, string>;
}

/** Internal single-attempt seam. SMTP uses the key for correlation, not deduplication. */
export interface BoundedMailOptions {
  signal: AbortSignal;
  timeoutMs: number;
  idempotencyKey: string;
}

export interface BoundedMailOutcome {
  /** Aborted means no connection/request was started. Uncertain may have been accepted. */
  status: 'accepted' | 'failed' | 'uncertain' | 'aborted';
  /** A false value requires the dispatcher to stop before another attempt. */
  closed: boolean;
}

const BOUNDED_MAIL_MAX_BYTES = 256 * 1024;
const BOUNDED_MAIL_RESPONSE_BYTES = 16 * 1024;
const BOUNDED_MAIL_CLOSE_MS = 1_000;

interface ActiveBoundedMail {
  controller: AbortController;
  settled: Promise<BoundedMailOutcome>;
}

/**
 * Backoff schedule (in ms) applied between sendMail attempts.
 * 3 attempts total — first send + 2 retries with 1s, 4s, 16s backoff.
 * Re-thrown after the final failure so callers (auth invite flow,
 * password reset, billing receipts, screen-offline alerts) can surface
 * a UI error instead of silently dropping the email.
 */
const RETRY_BACKOFF_MS: readonly number[] = [1_000, 4_000, 16_000];

/**
 * Tiny abstraction so MailService can swap the real `nodemailer.Transporter`
 * for the in-process console transport without conditional branches in
 * the send path.
 */
interface MailTransport {
  readonly kind: 'smtp' | 'console' | 'resend';
  readonly description: string;
  send(options: SendMailOptions): Promise<void>;
}

@Injectable()
export class MailService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailService.name);
  private transport!: MailTransport;
  private readonly boundedAttempts = new Set<ActiveBoundedMail>();
  private stopping = false;
  private boundedClosureFailed = false;

  constructor(private readonly config: ConfigService<EnvConfig, true>) {}

  /**
   * Build the transport once on module init and reuse it across calls.
   * SMTP transports maintain a connection pool internally — re-creating
   * per send would defeat that and trigger needless TCP handshakes.
   */
  onModuleInit(): void {
    this.transport = this.buildTransport();
    this.logger.log(`Mail transport ready: ${this.transport.description}`);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    const attempts = [...this.boundedAttempts];
    for (const attempt of attempts) attempt.controller.abort();
    const settled = Promise.all(attempts.map(attempt => attempt.settled)).then(results => {
      if (results.some(result => !result.closed)) this.boundedClosureFailed = true;
    });
    const closed = await this.confirmBoundedClose(settled, BOUNDED_MAIL_CLOSE_MS * 2);
    if (!closed || this.boundedClosureFailed) {
      const message = 'Bounded mail shutdown closure is unconfirmed';
      this.logger.error(message, new Error(message).stack);
      throw new ServiceUnavailableException(message);
    }
  }

  /** No internal retry, console acceptance, provider error text, or recipient metadata. */
  async sendOnce(message: MailMessage, options: BoundedMailOptions): Promise<BoundedMailOutcome> {
    if (this.stopping || options.signal.aborted) return { status: 'aborted', closed: true };
    try {
      if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 100 || options.timeoutMs > 30_000 ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(options.idempotencyKey) ||
          Buffer.byteLength(JSON.stringify(message), 'utf8') > BOUNDED_MAIL_MAX_BYTES) {
        return { status: 'failed', closed: true };
      }
    } catch {
      return { status: 'failed', closed: true };
    }
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    options.signal.addEventListener('abort', abort, { once: true });
    if (options.signal.aborted) abort();
    const timer = setTimeout(abort, options.timeoutMs);
    timer.unref();
    const settled = Promise.resolve().then(async (): Promise<BoundedMailOutcome> => {
      if (controller.signal.aborted || this.stopping) return { status: 'aborted', closed: true };
      const key = this.config.get('RESEND_API_KEY', { infer: true });
      if (key) return this.sendResendOnce(message, options, controller.signal, key);
      const host = this.config.get('MAIL_HOST', { infer: true });
      if (!host) return { status: 'failed', closed: true };
      return this.sendSmtpOnce(message, options, controller.signal, host);
    }).catch((): BoundedMailOutcome => ({ status: 'uncertain', closed: false }));
    const active = { controller, settled };
    this.boundedAttempts.add(active);
    try {
      const result = await settled;
      if (!result.closed) { this.stopping = true; this.boundedClosureFailed = true; }
      if (result.status !== 'accepted') {
        const summary = 'Bounded mail attempt ended as ' + result.status;
        this.logger.warn(summary);
      } else this.logger.log('Bounded mail accepted by transport');
      return result;
    } finally {
      clearTimeout(timer);
      options.signal.removeEventListener('abort', abort);
      this.boundedAttempts.delete(active);
    }
  }

  private async sendSmtpOnce(message: MailMessage, options: BoundedMailOptions, signal: AbortSignal,
    host: string): Promise<BoundedMailOutcome> {
    let socket: Socket | undefined;
    let connected = false;
    let socketClosed = Promise.resolve();
    let transport: Transporter<SMTPTransport.SentMessageInfo> | undefined;
    let status: BoundedMailOutcome['status'] = 'failed';
    const abort = (): void => { socket?.destroy(); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (signal.aborted) return { status: 'aborted', closed: true };
      const user = this.config.get('MAIL_USER', { infer: true });
      const pass = this.config.get('MAIL_PASSWORD', { infer: true });
      const smtpOptions: SMTPTransport.Options = {
        host, port: this.config.get('MAIL_PORT', { infer: true }),
        secure: this.config.get('MAIL_SECURE', { infer: true }),
        auth: user && pass ? { user, pass } : undefined,
        connectionTimeout: options.timeoutMs, greetingTimeout: options.timeoutMs,
        socketTimeout: options.timeoutMs, dnsTimeout: options.timeoutMs,
        logger: false, debug: false,
        getSocket: (_settings, callback): void => {
          if (signal.aborted) { callback(new Error('Mail attempt aborted'), {}); return; }
          const ownedSocket = new Socket();
          socket = ownedSocket;
          socketClosed = new Promise<void>(resolve => ownedSocket.once('close', () => resolve()));
          let callbackDone = false;
          ownedSocket.once('error', () => {
            if (!callbackDone) { callbackDone = true; callback(new Error('Mail connection failed'), {}); }
          });
          ownedSocket.once('close', () => {
            if (!callbackDone) { callbackDone = true; callback(new Error('Mail connection closed'), {}); }
          });
          ownedSocket.connect(this.config.get('MAIL_PORT', { infer: true }), host, () => {
            connected = true;
            if (callbackDone) return;
            callbackDone = true;
            if (signal.aborted) { ownedSocket.destroy(); callback(new Error('Mail attempt aborted'), {}); }
            else callback(null, { connection: ownedSocket });
          });
        },
      };
      transport = nodemailer.createTransport(smtpOptions);
      const sent = transport.sendMail({
        from: this.fromAddress, replyTo: this.replyToAddress,
        to: message.to, subject: message.subject, text: message.text, html: message.html,
        headers: message.headers,
        messageId: `<${options.idempotencyKey}@notifications.vewport.com>`,
        disableFileAccess: true, disableUrlAccess: true,
      });
      // Destroying the exact underlying socket also terminates Nodemailer's TLS wrapper.
      const completed = await this.awaitBoundedSend(sent, signal);
      if (completed.kind === 'aborted') status = connected ? 'uncertain' : 'aborted';
      else if (completed.kind === 'fulfilled') status = completed.value.accepted.length > 0 ? 'accepted' : 'failed';
      else status = this.smtpFailureStatus(completed.error, connected);
      socket?.destroy();
      transport.close();
      const closed = await this.confirmBoundedClose(Promise.all([socketClosed, sent.then(() => undefined, () => undefined)]));
      return { status: !closed && status === 'accepted' ? 'uncertain' : status, closed };
    } catch {
      socket?.destroy();
      transport?.close();
      const closed = await this.confirmBoundedClose(socketClosed);
      return { status: connected ? 'uncertain' : signal.aborted ? 'aborted' : 'failed', closed };
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  private smtpFailureStatus(error: unknown, connected: boolean): BoundedMailOutcome['status'] {
    if (!connected) return 'failed';
    if (typeof error === 'object' && error !== null && 'responseCode' in error &&
        typeof error.responseCode === 'number' && error.responseCode >= 400 && error.responseCode <= 599) return 'failed';
    return 'uncertain';
  }

  private async sendResendOnce(message: MailMessage, options: BoundedMailOptions, signal: AbortSignal,
    apiKey: string): Promise<BoundedMailOutcome> {
    const agent = new Agent({ connect: { timeout: options.timeoutMs }, headersTimeout: options.timeoutMs,
      bodyTimeout: options.timeoutMs, maxHeaderSize: BOUNDED_MAIL_RESPONSE_BYTES });
    const work = (async (): Promise<BoundedMailOutcome['status']> => {
      let status: BoundedMailOutcome['status'] = 'uncertain';
      try {
        if (signal.aborted) status = 'aborted';
        else {
          const response = await boundedFetch('https://api.resend.com/emails', {
            method: 'POST', redirect: 'error', signal, dispatcher: agent,
            headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', 'Idempotency-Key': options.idempotencyKey },
            body: JSON.stringify({ from: this.fromAddress, to: message.to, subject: message.subject,
              text: message.text, html: message.html, reply_to: this.replyToAddress, headers: message.headers }),
          });
          if (response.status >= 400 && response.status < 500 && response.status !== 408) status = 'failed';
          if (response.body) {
            const reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let size = 0;
            try {
              for (;;) {
                const part = await reader.read();
                if (part.done) break;
                size += part.value.byteLength;
                if (size > BOUNDED_MAIL_RESPONSE_BYTES) throw new Error('Mail response exceeds limit');
                chunks.push(part.value);
              }
              if (response.ok) {
                const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                if (typeof payload === 'object' && payload !== null && 'id' in payload &&
                    typeof payload.id === 'string' && payload.id.length > 0 && payload.id.length <= 255) status = 'accepted';
              }
            } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
          }
        }
      } catch {
        // No provider error, recipient, message body or credential is exposed.
      }
      return status;
    })();
    const completed = await this.awaitBoundedSend(work, signal);
    const status = completed.kind === 'fulfilled' ? completed.value : 'uncertain';
    const closed = await this.confirmBoundedClose(Promise.all([agent.destroy(), work]));
    return { status: !closed && status === 'accepted' ? 'uncertain' : status, closed };
  }

  private async awaitBoundedSend<T>(work: Promise<T>, signal: AbortSignal): Promise<
    { kind: 'fulfilled'; value: T } | { kind: 'rejected'; error: unknown } | { kind: 'aborted' }> {
    let abort: (() => void) | undefined;
    try {
      return await Promise.race([
        work.then(value => ({ kind: 'fulfilled' as const, value }), (error: unknown) => ({ kind: 'rejected' as const, error })),
        new Promise<{ kind: 'aborted' }>(resolve => {
          abort = () => resolve({ kind: 'aborted' });
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
        }),
      ]);
    } finally { if (abort) signal.removeEventListener('abort', abort); }
  }

  private async confirmBoundedClose(work: Promise<unknown>, timeoutMs = BOUNDED_MAIL_CLOSE_MS): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([work.then(() => true, () => false), new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), timeoutMs); timer.unref();
      })]);
    } finally { if (timer) clearTimeout(timer); }
  }

  /**
   * True only when mail is going to the in-process dev console — i.e. nothing
   * actually leaves the box and no mailbox can receive an invitation link.
   *
   * SECURITY: this is the gate that decides whether an API response may echo a
   * raw invitation token back to the caller (see `MembersService`). Under any
   * real transport the token must reach the invitee's mailbox and NOWHERE else,
   * because possession of it is what proves the invitee owns that address.
   *
   * Fails CLOSED when the transport has not been built yet (`onModuleInit` has
   * not run): an unknown transport is treated as a real one, never as console.
   */
  isDevConsoleTransport(): boolean {
    return this.transport?.kind === 'console';
  }

  private get fromAddress(): string {
    const name = this.config.get('MAIL_FROM_NAME', { infer: true });
    const address = this.config.get('MAIL_FROM_ADDRESS', { infer: true });
    return `${name} <${address}>`;
  }

  /**
   * Reply-To for every outbound message, or `undefined` when unconfigured.
   *
   * `MAIL_FROM_ADDRESS` is a no-reply sender with no mailbox behind it, so a
   * reply to a password-reset or invite would otherwise bounce into nothing.
   * Returning `undefined` omits the header rather than emitting an empty one.
   */
  private get replyToAddress(): string | undefined {
    const address = this.config.get('MAIL_REPLY_TO', { infer: true });
    if (address === undefined || address.length === 0) {
      return undefined;
    }
    const name = this.config.get('MAIL_FROM_NAME', { infer: true });
    return `${name} <${address}>`;
  }

  private buildTransport(): MailTransport {
    // Managed ESP takes precedence: if RESEND_API_KEY is set, send via Resend
    // regardless of MAIL_HOST. Keeps deliverability + List-Unsubscribe handling
    // in one place; falling back to SMTP/console when the key is absent.
    const resendApiKey = this.config.get('RESEND_API_KEY', { infer: true });
    if (resendApiKey !== undefined && resendApiKey.length > 0) {
      const resend = new Resend(resendApiKey);
      const fromAddress = this.fromAddress;
      return {
        kind: 'resend',
        description: 'resend (RESEND_API_KEY set)',
        async send(options: SendMailOptions): Promise<void> {
          const to = Array.isArray(options.to)
            ? options.to.map((t) => String(t))
            : String(options.to ?? '');
          const { error } = await resend.emails.send({
            from: String(options.from ?? fromAddress),
            to,
            replyTo:
              options.replyTo === undefined ? undefined : String(options.replyTo),
            subject: String(options.subject ?? ''),
            text: String(options.text ?? ''),
            html: typeof options.html === 'string' ? options.html : undefined,
            headers: options.headers as Record<string, string> | undefined,
          });
          if (error) {
            throw new Error(`Resend send failed: ${error.message}`);
          }
        },
      };
    }

    const host = this.config.get('MAIL_HOST', { infer: true });

    // No MAIL_HOST → dev console transport. Keeps `pnpm dev` working
    // out of the box without any SMTP setup.
    if (host === undefined || host.length === 0) {
      const logger = this.logger;
      const fromAddress = this.fromAddress;
      return {
        kind: 'console',
        description: 'console (MAIL_HOST unset; dev transport)',
        async send(options: SendMailOptions): Promise<void> {
          const to = Array.isArray(options.to) ? options.to.join(', ') : String(options.to ?? '');
          const replyTo =
            options.replyTo === undefined ? '' : ` replyTo=${String(options.replyTo)}`;
          logger.warn(
            `[mail:console] from=${fromAddress}${replyTo} to=${to} subject="${String(options.subject ?? '')}"`,
          );
          logger.warn(`[mail:console] body:\n${String(options.text ?? '')}`);
        },
      };
    }

    // MAIL_HOST is set → real SMTP. Validate the from-address env up
    // front so we fail loudly at boot rather than silently producing
    // emails with a missing From header at first send.
    const fromAddress = this.config.get('MAIL_FROM_ADDRESS', { infer: true });
    if (fromAddress === undefined || String(fromAddress).length === 0) {
      throw new InternalServerErrorException(
        'MAIL_FROM_ADDRESS must be set when MAIL_HOST is set (real SMTP transport requires a From address).',
      );
    }
    const fromName = this.config.get('MAIL_FROM_NAME', { infer: true });
    if (fromName === undefined || String(fromName).length === 0) {
      throw new InternalServerErrorException(
        'MAIL_FROM_NAME must be set when MAIL_HOST is set (real SMTP transport requires a From name).',
      );
    }

    const port = this.config.get('MAIL_PORT', { infer: true });
    const secure = this.config.get('MAIL_SECURE', { infer: true });
    const user = this.config.get('MAIL_USER', { infer: true });
    const pass = this.config.get('MAIL_PASSWORD', { infer: true });

    const auth =
      user !== undefined && user.length > 0 && pass !== undefined && pass.length > 0
        ? { user, pass }
        : undefined;

    const transporter: Transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth,
    });

    // Mask the password for the boot log line. Never include `pass` in
    // any subsequent error/info logs either.
    const authDescription =
      auth === undefined ? 'no-auth' : `auth=${auth.user}/${'*'.repeat(8)}`;
    const description = `smtp host=${host} port=${port} secure=${secure} ${authDescription}`;

    return {
      kind: 'smtp',
      description,
      send: async (options: SendMailOptions): Promise<void> => {
        await transporter.sendMail(options);
      },
    };
  }

  async send(message: MailMessage): Promise<void> {
    const options: SendMailOptions = {
      from: this.fromAddress,
      replyTo: this.replyToAddress,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: {
        // Every automated send is its own conversation. Our subjects are fixed
        // strings ("Verify your Vewport email address"), and Gmail collapses
        // same-subject/same-sender mail into one thread — so a re-requested
        // verification link arrives COLLAPSED UNDER the stale one and the user
        // opens the expired token. A unique per-message id defeats that
        // grouping; it is the documented header for exactly this case.
        'X-Entity-Ref-ID': randomUUID(),
        // Caller headers last so lifecycle's List-Unsubscribe (RFC 8058) wins
        // on any key it sets.
        ...message.headers,
      },
    };

    let lastError: Error | undefined;

    for (let attempt = 1; attempt <= RETRY_BACKOFF_MS.length; attempt++) {
      try {
        this.logger.log(
          `Mail send attempt ${attempt}/${RETRY_BACKOFF_MS.length} via ${this.transport.kind} ` +
            `to=${message.to} subject="${message.subject}"`,
        );
        await this.transport.send(options);
        if (attempt > 1) {
          this.logger.log(
            `Mail send succeeded on attempt ${attempt} to=${message.to} subject="${message.subject}"`,
          );
        }
        return;
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        lastError = err;
        const isFinalAttempt = attempt === RETRY_BACKOFF_MS.length;
        if (isFinalAttempt) {
          // The full nodemailer error includes the SMTP server response
          // when present — log it at error level for ops + Sentry.
          this.logger.error(
            `Mail send failed after ${attempt} attempts to=${message.to} ` +
              `subject="${message.subject}": ${err.message}`,
            err.stack,
          );
          break;
        }
        const backoff = RETRY_BACKOFF_MS[attempt - 1];
        this.logger.log(
          `Mail send attempt ${attempt} failed (${err.message}); retrying in ${backoff}ms`,
        );
        await sleep(backoff);
      }
    }

    // Re-throw so callers (auth invite, password reset, billing,
    // screen-offline alerts) can surface a real error to the UI / API
    // client instead of silently dropping the email.
    throw new InternalServerErrorException(
      `Failed to send email after ${RETRY_BACKOFF_MS.length} attempts: ${
        lastError !== undefined ? lastError.message : 'unknown error'
      }`,
    );
  }

  async sendPasswordReset(to: string, resetUrl: string, expiresInMinutes: number): Promise<void> {
    await this.send({
      to,
      subject: 'Reset your Vewport password',
      text:
        `A password reset was requested for your Vewport account.\n\n` +
        `Open this link to set a new password (expires in ${expiresInMinutes} minutes):\n` +
        `${resetUrl}\n\n` +
        `If you did not request this, you can safely ignore this email.`,
      html: renderMailHtml({
        heading: 'Reset your password',
        paragraphs: [`A password reset was requested for your Vewport account.`],
        cta: { label: 'Set a new password', url: resetUrl },
        footerLines: [
          `This link expires in ${expiresInMinutes} minutes and can be used once.`,
          `If you did not request this, you can safely ignore this email — your password stays unchanged.`,
        ],
      }),
    });
  }

  async sendEmailVerification(to: string, verifyUrl: string): Promise<void> {
    await this.send({
      to,
      subject: 'Verify your Vewport email address',
      text:
        `Welcome to Vewport!\n\n` +
        `Confirm this email address by opening the link below:\n` +
        `${verifyUrl}\n\n` +
        `If you did not create a Vewport account, you can safely ignore this email.`,
      html: renderMailHtml({
        heading: 'Confirm your email address',
        paragraphs: [
          `Welcome to Vewport!`,
          `Confirm this email address to unlock every feature of your account.`,
        ],
        cta: { label: 'Verify email address', url: verifyUrl },
        footerLines: [
          `If you did not create a Vewport account, you can safely ignore this email.`,
        ],
      }),
    });
  }

  async sendOrgInvitation(
    to: string,
    params: { orgName: string; inviterName: string; acceptUrl: string; expiresInDays: number },
  ): Promise<void> {
    await this.send({
      to,
      subject: `You've been invited to join ${params.orgName} on Vewport`,
      text:
        `${params.inviterName} invited you to join the Vewport organization "${params.orgName}".\n\n` +
        `Accept the invitation and set your password here (expires in ${params.expiresInDays} days):\n` +
        `${params.acceptUrl}\n\n` +
        `If you were not expecting this invitation, you can safely ignore this email.`,
      html: renderMailHtml({
        heading: `Join ${params.orgName} on Vewport`,
        paragraphs: [
          `${params.inviterName} invited you to join the Vewport organization "${params.orgName}".`,
          `Accept the invitation and set your password to get started.`,
        ],
        cta: { label: 'Accept invitation', url: params.acceptUrl },
        footerLines: [
          `This invitation expires in ${params.expiresInDays} days.`,
          `If you were not expecting this invitation, you can safely ignore this email.`,
        ],
      }),
    });
  }

  /**
   * Security alert: a sign-in arrived from a device/network never seen on this
   * account. Sent ONLY to the address on the account — never to an address that
   * came from the request — so it cannot be aimed at a third party.
   *
   * Transactional, not marketing: it carries no List-Unsubscribe header and is
   * not gated on `emailPrefs`. See LoginAlertService for the rationale.
   *
   * `ipAddress` is printed verbatim. No geolocation is performed; resolving it
   * would require handing the address to an external service.
   */
  async sendNewDeviceLoginAlert(
    to: string,
    params: {
      firstName: string | null;
      deviceDescription: string;
      ipAddress: string | null;
      signedInAt: Date;
      securityUrl: string;
      /**
       * True when the sign-in presented the CORRECT password but was stopped at
       * the two-factor prompt (no session was minted). Changes the wording only
       * — for the account owner mid-login it must read as reassurance, and for
       * a victim it must say plainly that the password itself is compromised.
       */
      blockedBySecondFactor: boolean;
    },
  ): Promise<void> {
    const greeting =
      params.firstName !== null && params.firstName.trim().length > 0
        ? `Hi ${params.firstName.trim()},`
        : 'Hi,';
    // UTC + explicit label: the recipient's timezone is unknown here, and a
    // wrong-but-unlabelled local time is worse than a correct absolute one.
    const when = `${params.signedInAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
    const where =
      params.ipAddress !== null && params.ipAddress.length > 0
        ? params.ipAddress
        : 'an unknown address';

    const lead = params.blockedBySecondFactor
      ? `Your password was just used to sign in to your Vewport account from a ` +
        `device we haven't seen before. The attempt was stopped at your ` +
        `two-factor prompt — no one got in without it.`
      : `Your Vewport account was just signed in to from a device we haven't seen before.`;
    const ifYou = params.blockedBySecondFactor
      ? `If this was you, finish signing in with your authenticator as usual — ` +
        `we won't email you again for this device.`
      : `If this was you, there's nothing to do — we won't email you again for this device.`;
    const ifNotYou = params.blockedBySecondFactor
      ? `If this was NOT you, someone else knows your password. Act now:`
      : `If this was NOT you, act now:`;

    await this.send({
      to,
      subject: params.blockedBySecondFactor
        ? 'Sign-in attempt stopped by two-factor authentication'
        : 'New sign-in to your Vewport account',
      text:
        `${greeting}\n\n` +
        `${lead}\n\n` +
        `  When:   ${when}\n` +
        `  Device: ${params.deviceDescription}\n` +
        `  IP:     ${where}\n\n` +
        `${ifYou}\n\n` +
        `${ifNotYou}\n` +
        `  1. Change your password.\n` +
        `  2. Sign out every other session.\n\n` +
        `Both are here: ${params.securityUrl}\n\n` +
        `We show the IP address rather than a location because Vewport does not ` +
        `share your data with third-party geolocation services.`,
      html: renderMailHtml({
        heading: params.blockedBySecondFactor
          ? 'Sign-in attempt stopped by two-factor authentication'
          : 'New sign-in to your account',
        paragraphs: [greeting, lead],
        facts: [
          { label: 'When', value: when },
          { label: 'Device', value: params.deviceDescription },
          { label: 'IP', value: where },
        ],
        cta: { label: 'Review security settings', url: params.securityUrl },
        paragraphsAfterCta: [
          ifYou,
          `${ifNotYou}\n1. Change your password.\n2. Sign out every other session.`,
        ],
        footerLines: [
          `We show the IP address rather than a location because Vewport does not ` +
            `share your data with third-party geolocation services.`,
        ],
      }),
    });
  }

  async sendOrgMembershipAdded(
    to: string,
    params: { orgName: string; inviterName: string; loginUrl: string },
  ): Promise<void> {
    await this.send({
      to,
      subject: `You've been added to ${params.orgName} on Vewport`,
      text:
        `${params.inviterName} added you to the Vewport organization "${params.orgName}".\n\n` +
        `Sign in with your existing Vewport credentials to access it:\n` +
        `${params.loginUrl}\n\n` +
        `If you think this was a mistake, reply to let the sender know.`,
      html: renderMailHtml({
        heading: `You've been added to ${params.orgName}`,
        paragraphs: [
          `${params.inviterName} added you to the Vewport organization "${params.orgName}".`,
          `Sign in with your existing Vewport credentials to access it.`,
        ],
        cta: { label: 'Sign in', url: params.loginUrl },
        footerLines: [`If you think this was a mistake, reply to let the sender know.`],
      }),
    });
  }

  /**
   * ADR 182 — notify an org OWNER/ADMIN that someone asked to join. Best-effort:
   * a send failure never blocks the request being recorded. Sent only to
   * addresses on the org's own admin roster — never to an address from the
   * request — so it cannot be aimed at a third party.
   */
  async sendJoinRequestNotification(
    to: string,
    params: { orgName: string; requesterEmail: string; reviewUrl: string },
  ): Promise<void> {
    await this.send({
      to,
      subject: `${params.requesterEmail} asked to join ${params.orgName} on Vewport`,
      text:
        `${params.requesterEmail} requested to join your Vewport organization "${params.orgName}".\n\n` +
        `Review and approve or decline the request here:\n` +
        `${params.reviewUrl}\n\n` +
        `They can only see and request your organization because their verified email ` +
        `domain matches a domain you have verified.`,
      html: renderMailHtml({
        heading: 'New request to join your organization',
        paragraphs: [
          `${params.requesterEmail} requested to join your Vewport organization "${params.orgName}".`,
        ],
        cta: { label: 'Review request', url: params.reviewUrl },
        footerLines: [
          `They can only see and request your organization because their verified email ` +
            `domain matches a domain you have verified.`,
        ],
      }),
    });
  }

  /**
   * ADR 182 — tell a requester their join request was approved. Best-effort.
   */
  async sendJoinRequestApproved(
    to: string,
    params: { orgName: string; loginUrl: string },
  ): Promise<void> {
    await this.send({
      to,
      subject: `You've been approved to join ${params.orgName} on Vewport`,
      text:
        `Your request to join the Vewport organization "${params.orgName}" was approved.\n\n` +
        `Sign in to start working in it:\n` +
        `${params.loginUrl}\n`,
      html: renderMailHtml({
        heading: `You're in — welcome to ${params.orgName}`,
        paragraphs: [
          `Your request to join the Vewport organization "${params.orgName}" was approved.`,
        ],
        cta: { label: 'Sign in', url: params.loginUrl },
      }),
    });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
