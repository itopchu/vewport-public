import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { Socket } from 'node:net';
import * as nodemailer from 'nodemailer';
import { Agent, fetch as boundedFetch } from 'undici';
import { MailService, type BoundedMailOptions } from '../mail.service';

const sockets: FakeSocket[] = [];

class FakeSocket extends EventEmitter {
  destroyed = false;
  connect = jest.fn((_port: number, _host: string, connected: () => void): this => {
    queueMicrotask(connected);
    return this;
  });
  destroy = jest.fn((): this => {
    if (!this.destroyed) { this.destroyed = true; queueMicrotask(() => this.emit('close')); }
    return this;
  });
}

jest.mock('node:net', () => ({ Socket: jest.fn(() => {
  const socket = new FakeSocket(); sockets.push(socket); return socket;
}) }));
jest.mock('nodemailer');
jest.mock('undici', () => ({ Agent: jest.fn(), fetch: jest.fn() }));

const createTransport = nodemailer.createTransport as jest.MockedFunction<typeof nodemailer.createTransport>;
const fetchMock = boundedFetch as jest.MockedFunction<typeof boundedFetch>;
const agentMock = Agent as jest.MockedClass<typeof Agent>;
const socketMock = Socket as jest.MockedClass<typeof Socket>;
type Config = ConstructorParameters<typeof MailService>[0];
type SmtpOptions = {
  getSocket: (options: object, callback: (error: Error | null, result: { connection?: FakeSocket }) => void) => void;
};

function config(values: Record<string, unknown> = {}): Config {
  const env: Record<string, unknown> = {
    MAIL_HOST: 'smtp.invalid', MAIL_PORT: 2525, MAIL_SECURE: false,
    MAIL_FROM_NAME: 'Synthetic', MAIL_FROM_ADDRESS: 'from@example.invalid', ...values,
  };
  return { get: (key: string): unknown => env[key] } as unknown as Config;
}

const message = { to: 'recipient@example.invalid', subject: 'Synthetic notice', text: 'Synthetic body' };
function options(signal = new AbortController().signal): BoundedMailOptions {
  return { signal, timeoutMs: 100, idempotencyKey: 'intent_123' };
}

function smtp(send: (socket: FakeSocket) => Promise<unknown>, close = jest.fn()): {
  sendMail: jest.Mock; close: jest.Mock;
} {
  const sendMail = jest.fn(() => new Promise<unknown>((resolve, reject) => {
    const settings = createTransport.mock.calls.at(-1)?.[0] as unknown as SmtpOptions;
    settings.getSocket({}, (error, result) => {
      if (error || !result.connection) { reject(error ?? new Error('No socket')); return; }
      send(result.connection).then(resolve, reject);
    });
  }));
  createTransport.mockReturnValue({ sendMail, close } as unknown as ReturnType<typeof nodemailer.createTransport>);
  return { sendMail, close };
}

function response(status: number, chunks: Uint8Array[]): Awaited<ReturnType<typeof boundedFetch>> {
  let index = 0;
  return {
    status, ok: status >= 200 && status < 300,
    body: { getReader: () => ({
      read: async () => index < chunks.length ? { done: false, value: chunks[index++] } : { done: true, value: undefined },
      cancel: async () => undefined, releaseLock: () => undefined,
    }) },
  } as unknown as Awaited<ReturnType<typeof boundedFetch>>;
}

describe('MailService bounded single attempt', () => {
  beforeEach(() => {
    jest.resetAllMocks(); sockets.length = 0;
    // resetAllMocks also clears the constructor installed by the module factory.
    socketMock.mockImplementation(() => {
      const socket = new FakeSocket(); sockets.push(socket); return socket as unknown as Socket;
    });
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
    agentMock.mockImplementation(() => ({ destroy: jest.fn().mockResolvedValue(undefined) }) as unknown as Agent);
  });
  afterEach(() => jest.useRealTimers());

  it('does not log console mail or claim external acceptance', async () => {
    const service = new MailService(config({ MAIL_HOST: undefined }));
    await expect(service.sendOnce(message, options())).resolves.toEqual({ status: 'failed', closed: true });
    expect(createTransport).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses malformed settings and oversized payloads before any I/O', async () => {
    const service = new MailService(config());
    for (const settings of [{ ...options(), timeoutMs: 99 }, { ...options(), timeoutMs: 30_001 },
      { ...options(), idempotencyKey: 'secret\nheader' }]) {
      await expect(service.sendOnce(message, settings)).resolves.toEqual({ status: 'failed', closed: true });
    }
    await expect(service.sendOnce({ ...message, text: 'x'.repeat(262_145) }, options()))
      .resolves.toEqual({ status: 'failed', closed: true });
    expect(createTransport).not.toHaveBeenCalled();
  });

  it('aborts before allocation and preserves the separate legacy transport', async () => {
    const controller = new AbortController(); controller.abort();
    const service = new MailService(config());
    await expect(service.sendOnce(message, options(controller.signal))).resolves.toEqual({ status: 'aborted', closed: true });
    expect(createTransport).not.toHaveBeenCalled();
  });

  it('accepts only an SMTP acknowledgement and closes its one owned socket', async () => {
    const transport = smtp(async () => ({ accepted: [message.to] }));
    const service = new MailService(config({ MAIL_SECURE: true }));
    await expect(service.sendOnce(message, options())).resolves.toEqual({ status: 'accepted', closed: true });
    expect(transport.sendMail).toHaveBeenCalledTimes(1);
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ secure: true,
      connectionTimeout: 100, greetingTimeout: 100, socketTimeout: 100, dnsTimeout: 100, logger: false, debug: false }));
    expect(transport.sendMail).toHaveBeenCalledWith(expect.objectContaining({
      messageId: '<intent_123@notifications.vewport.com>', disableFileAccess: true, disableUrlAccess: true,
    }));
    expect(sockets[0].destroyed).toBe(true); expect(transport.close).toHaveBeenCalledTimes(1);
  });

  it('does not retry an explicit SMTP rejection and redacts its provider details', async () => {
    const transport = smtp(async () => { throw Object.assign(new Error('secret recipient/provider'), { responseCode: 550 }); });
    const service = new MailService(config());
    const result = await service.sendOnce(message, options());
    expect(result).toEqual({ status: 'failed', closed: true });
    expect(JSON.stringify(result)).not.toContain('secret'); expect(transport.sendMail).toHaveBeenCalledTimes(1);
  });

  it('retains uncertainty after an ambiguous connected SMTP failure', async () => {
    smtp(async () => { throw new Error('lost response after DATA'); });
    await expect(new MailService(config()).sendOnce(message, options())).resolves.toEqual({ status: 'uncertain', closed: true });
  });

  it('destroys a hanging socket at deadline and awaits send settlement without resending', async () => {
    const transport = smtp(socket => new Promise((_resolve, reject) => socket.once('close', () => reject(new Error('closed')))));
    const pending = new MailService(config()).sendOnce(message, options());
    await jest.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toEqual({ status: 'uncertain', closed: true });
    expect(sockets[0].destroyed).toBe(true); expect(transport.sendMail).toHaveBeenCalledTimes(1);
  });

  it('reports unconfirmed send settlement and refuses another allocation', async () => {
    smtp(async () => new Promise<never>(() => undefined));
    const service = new MailService(config());
    const pending = service.sendOnce(message, options());
    await jest.advanceTimersByTimeAsync(1_100);
    await expect(pending).resolves.toEqual({ status: 'uncertain', closed: false });
    await expect(service.sendOnce(message, options())).resolves.toEqual({ status: 'aborted', closed: true });
    expect(createTransport).toHaveBeenCalledTimes(1);
    await expect(service.onModuleDestroy()).rejects.toThrow('Bounded mail shutdown closure is unconfirmed');
  });

  it('module shutdown aborts owned work and confirms completion', async () => {
    smtp(socket => new Promise((_resolve, reject) => socket.once('close', () => reject(new Error('closed')))));
    const service = new MailService(config());
    const pending = service.sendOnce(message, { ...options(), timeoutMs: 5_000 });
    await jest.advanceTimersByTimeAsync(0);
    await service.onModuleDestroy();
    await expect(pending).resolves.toEqual({ status: 'uncertain', closed: true });
    await expect(service.sendOnce(message, options())).resolves.toEqual({ status: 'aborted', closed: true });
  });

  it('sends one fixed-origin Resend request with stable idempotency and owned dispatcher', async () => {
    fetchMock.mockResolvedValue(response(200, [Buffer.from('{"id":"synthetic-mail"}')]));
    const service = new MailService(config({ RESEND_API_KEY: 'synthetic-private-key' }));
    await expect(service.sendOnce(message, options())).resolves.toEqual({ status: 'accepted', closed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('https://api.resend.com/emails', expect.objectContaining({
      method: 'POST', redirect: 'error', headers: expect.objectContaining({ 'Idempotency-Key': 'intent_123' }),
      dispatcher: expect.anything(), signal: expect.anything(),
    }));
    expect(agentMock.mock.results[0].value.destroy).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401, 429])('classifies explicit Resend HTTP %s rejection as failed', async status => {
    fetchMock.mockResolvedValue(response(status, [Buffer.from('{"message":"secret provider response"}')]));
    await expect(new MailService(config({ RESEND_API_KEY: 'synthetic' })).sendOnce(message, options()))
      .resolves.toEqual({ status: 'failed', closed: true });
  });

  it.each([408, 500, 503])('retains uncertainty for Resend HTTP %s', async status => {
    fetchMock.mockResolvedValue(response(status, []));
    await expect(new MailService(config({ RESEND_API_KEY: 'synthetic' })).sendOnce(message, options()))
      .resolves.toEqual({ status: 'uncertain', closed: true });
  });

  it('does not accept oversized or malformed success responses', async () => {
    const service = new MailService(config({ RESEND_API_KEY: 'synthetic' }));
    fetchMock.mockResolvedValueOnce(response(200, [Buffer.alloc(16_385)]));
    fetchMock.mockResolvedValueOnce(response(200, [Buffer.from('not JSON')]));
    for (let count = 0; count < 2; count++) {
      await expect(service.sendOnce(message, options())).resolves.toEqual({ status: 'uncertain', closed: true });
    }
  });

  it('aborts Resend at deadline, destroys its agent, and never retries', async () => {
    fetchMock.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const pending = new MailService(config({ RESEND_API_KEY: 'synthetic' })).sendOnce(message, options());
    await jest.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toEqual({ status: 'uncertain', closed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(agentMock.mock.results[0].value.destroy).toHaveBeenCalledTimes(1);
  });

  it('does not promote an accepted response when agent closure is unconfirmed', async () => {
    agentMock.mockImplementation(() => ({ destroy: jest.fn(() => new Promise<void>(() => undefined)) }) as unknown as Agent);
    fetchMock.mockResolvedValue(response(200, [Buffer.from('{"id":"synthetic-mail"}')]));
    const service = new MailService(config({ RESEND_API_KEY: 'synthetic' }));
    const pending = service.sendOnce(message, options());
    await jest.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toEqual({ status: 'uncertain', closed: false });
    await expect(service.onModuleDestroy()).rejects.toThrow('Bounded mail shutdown closure is unconfirmed');
  });
});
