import 'reflect-metadata';
import * as nodemailer from 'nodemailer';
import { MailService } from '../mail.service';

jest.mock('nodemailer');

const createTransportMock = nodemailer.createTransport as jest.MockedFunction<
  typeof nodemailer.createTransport
>;

interface EnvOverrides {
  MAIL_HOST?: string;
  MAIL_PORT?: number;
  MAIL_USER?: string;
  MAIL_PASSWORD?: string;
  MAIL_SECURE?: boolean;
  MAIL_FROM_ADDRESS?: string;
  MAIL_FROM_NAME?: string;
  MAIL_REPLY_TO?: string;
}

type ConfigServiceLike = ConstructorParameters<typeof MailService>[0];

function configWith(overrides: EnvOverrides): ConfigServiceLike {
  const env: Record<string, unknown> = {
    MAIL_HOST: undefined,
    MAIL_PORT: 587,
    MAIL_USER: undefined,
    MAIL_PASSWORD: undefined,
    MAIL_SECURE: false,
    MAIL_FROM_ADDRESS: 'noreply@vewport.com',
    MAIL_FROM_NAME: 'Vewport',
    MAIL_REPLY_TO: undefined,
    ...overrides,
  };
  return {
    get: (key: string): unknown => env[key],
  } as unknown as ConfigServiceLike;
}

describe('MailService', () => {
  beforeEach(() => {
    createTransportMock.mockReset();
    jest.useRealTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('uses the dev console transport when MAIL_HOST is unset (no nodemailer.createTransport call)', async () => {
    const service = new MailService(configWith({ MAIL_HOST: undefined }));
    service.onModuleInit();

    expect(createTransportMock).not.toHaveBeenCalled();

    // Should not throw — console transport just logs.
    await expect(
      service.send({ to: 'user@example.com', subject: 'hi', text: 'body' }),
    ).resolves.toBeUndefined();
  });

  it('builds a real SMTP transport with the configured host/port/auth/secure when MAIL_HOST is set', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: 'abc' });
    createTransportMock.mockReturnValue({
      sendMail,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const service = new MailService(
      configWith({
        MAIL_HOST: 'smtp.mailgun.org',
        MAIL_PORT: 587,
        MAIL_USER: 'postmaster@example.com',
        MAIL_PASSWORD: 'shh-secret',
        MAIL_SECURE: false,
      }),
    );
    service.onModuleInit();

    expect(createTransportMock).toHaveBeenCalledTimes(1);
    expect(createTransportMock).toHaveBeenCalledWith({
      host: 'smtp.mailgun.org',
      port: 587,
      secure: false,
      auth: { user: 'postmaster@example.com', pass: 'shh-secret' },
    });

    await service.send({ to: 'user@example.com', subject: 'hello', text: 'body' });

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Vewport <noreply@vewport.com>',
        to: 'user@example.com',
        subject: 'hello',
        text: 'body',
      }),
    );
  });

  it('sets Reply-To to the configured monitored mailbox (MAIL_FROM_ADDRESS is a no-reply sender)', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: 'abc' });
    createTransportMock.mockReturnValue({
      sendMail,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const service = new MailService(
      configWith({
        MAIL_HOST: 'smtp.zeptomail.eu',
        MAIL_REPLY_TO: 'support@vewport.com',
      }),
    );
    service.onModuleInit();

    await service.send({ to: 'user@example.com', subject: 'hello', text: 'body' });

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Vewport <noreply@vewport.com>',
        replyTo: 'Vewport <support@vewport.com>',
      }),
    );
  });

  it('omits the Reply-To header entirely when MAIL_REPLY_TO is unset', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: 'abc' });
    createTransportMock.mockReturnValue({
      sendMail,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const service = new MailService(configWith({ MAIL_HOST: 'smtp.zeptomail.eu' }));
    service.onModuleInit();

    await service.send({ to: 'user@example.com', subject: 'hello', text: 'body' });

    const options = sendMail.mock.calls[0][0] as { replyTo?: string };
    expect(options.replyTo).toBeUndefined();
  });

  it('gives every send a unique X-Entity-Ref-ID so Gmail never threads two automated emails together', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: 'abc' });
    createTransportMock.mockReturnValue({
      sendMail,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const service = new MailService(configWith({ MAIL_HOST: 'smtp.zeptomail.eu' }));
    service.onModuleInit();

    // Same recipient + same subject twice: the exact case Gmail collapses.
    await service.send({ to: 'user@example.com', subject: 'Verify your Vewport email address', text: 'a' });
    await service.send({ to: 'user@example.com', subject: 'Verify your Vewport email address', text: 'b' });

    const headersOf = (call: number): Record<string, string> =>
      (sendMail.mock.calls[call][0] as { headers: Record<string, string> }).headers;
    const first = headersOf(0)['X-Entity-Ref-ID'];
    const second = headersOf(1)['X-Entity-Ref-ID'];

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first).not.toBe(second);
  });

  it('lets caller headers (List-Unsubscribe) survive alongside the threading id', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: 'abc' });
    createTransportMock.mockReturnValue({
      sendMail,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const service = new MailService(configWith({ MAIL_HOST: 'smtp.zeptomail.eu' }));
    service.onModuleInit();

    await service.send({
      to: 'user@example.com',
      subject: 'Product tips',
      text: 'body',
      headers: { 'List-Unsubscribe': '<https://vewport.com/u/abc>' },
    });

    const headers = (sendMail.mock.calls[0][0] as { headers: Record<string, string> }).headers;
    expect(headers['List-Unsubscribe']).toBe('<https://vewport.com/u/abc>');
    expect(headers['X-Entity-Ref-ID']).toBeDefined();
  });

  it('throws at boot when MAIL_HOST is set but MAIL_FROM_ADDRESS is missing', () => {
    const service = new MailService(
      configWith({ MAIL_HOST: 'smtp.example.com', MAIL_FROM_ADDRESS: '' }),
    );
    expect(() => service.onModuleInit()).toThrow(/MAIL_FROM_ADDRESS/);
  });

  it('retries up to 3 times: rejects twice, then resolves', async () => {
    const sendMail = jest
      .fn()
      .mockRejectedValueOnce(new Error('temporary 421'))
      .mockRejectedValueOnce(new Error('temporary 421 again'))
      .mockResolvedValueOnce({ messageId: 'ok' });
    createTransportMock.mockReturnValue({
      sendMail,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const service = new MailService(
      configWith({
        MAIL_HOST: 'smtp.example.com',
        MAIL_USER: 'u',
        MAIL_PASSWORD: 'p',
      }),
    );
    service.onModuleInit();

    // Fake only setTimeout — leave microtasks/setImmediate real so
    // promise chains driven by sendMail's mock can settle between
    // timer advances.
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
    const sendPromise = service.send({
      to: 'user@example.com',
      subject: 'retry me',
      text: 'body',
    });

    // attempt 1 rejects → 1s backoff
    await jest.advanceTimersByTimeAsync(1_000);
    // attempt 2 rejects → 4s backoff
    await jest.advanceTimersByTimeAsync(4_000);
    // attempt 3 resolves

    await expect(sendPromise).resolves.toBeUndefined();
    expect(sendMail).toHaveBeenCalledTimes(3);
  });

  it('rejects with the last error when sendMail rejects 3 times', async () => {
    const finalError = new Error('permanent 550 mailbox unavailable');
    const sendMail = jest
      .fn()
      .mockRejectedValueOnce(new Error('attempt 1 failed'))
      .mockRejectedValueOnce(new Error('attempt 2 failed'))
      .mockRejectedValueOnce(finalError);
    createTransportMock.mockReturnValue({
      sendMail,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const service = new MailService(
      configWith({
        MAIL_HOST: 'smtp.example.com',
        MAIL_USER: 'u',
        MAIL_PASSWORD: 'p',
      }),
    );
    service.onModuleInit();

    jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
    const sendPromise = service.send({
      to: 'user@example.com',
      subject: 'will fail',
      text: 'body',
    });
    // Avoid an unhandled-rejection warning while we drive the timers.
    sendPromise.catch(() => undefined);

    await jest.advanceTimersByTimeAsync(1_000);
    await jest.advanceTimersByTimeAsync(4_000);

    await expect(sendPromise).rejects.toThrow(/permanent 550 mailbox unavailable/);
    expect(sendMail).toHaveBeenCalledTimes(3);
  });
});
