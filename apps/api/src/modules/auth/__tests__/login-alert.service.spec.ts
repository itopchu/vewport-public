import { LoginAlertService } from '../login-alert.service';
import type { LoginAlertUser } from '../login-alert.service';

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const CHROME_MAC_NEWER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0';

const USER: LoginAlertUser = {
  id: 'user-1',
  email: 'owner@example.com',
  firstName: 'Ada',
};

interface KnownPair {
  userAgent: string | null;
  ipAddress: string | null;
}

/**
 * Chainable query-builder stubs. Declared explicitly because the mock objects
 * are self-referential (`select: () => qb`), which TypeScript cannot infer
 * without an annotation — and an implicit `any` is a repo rule violation.
 */
interface RawQueryBuilderMock {
  select: jest.Mock;
  addSelect: jest.Mock;
  where: jest.Mock;
  andWhere: jest.Mock;
  distinct: jest.Mock;
  limit: jest.Mock;
  getRawMany: jest.Mock;
}

interface CountQueryBuilderMock {
  where: jest.Mock;
  andWhere: jest.Mock;
  getCount: jest.Mock;
}

function makeService(options: {
  knownPairs: KnownPair[];
  /** Rows on `refresh_tokens` INCLUDING revoked ones (what `hasAnySession` counts). */
  priorSessionCount?: number;
  existingAlert?: { lastSentAt: Date } | null;
  recentAlertCount?: number;
  sendImpl?: () => Promise<void>;
}): {
  service: LoginAlertService;
  sendNewDeviceLoginAlert: jest.Mock;
  insert: jest.Mock;
  save: jest.Mock;
  errorLogs: string[];
} {
  const sendNewDeviceLoginAlert = jest.fn(
    options.sendImpl ?? (async (): Promise<void> => undefined),
  );
  const mail = { sendNewDeviceLoginAlert };

  // refresh_tokens: DISTINCT (user_agent, ip_address) pairs on ACTIVE rows
  // (query builder), plus the all-rows count backing `hasAnySession`.
  const refreshRepo = {
    createQueryBuilder: jest.fn((): RawQueryBuilderMock => {
      const qb: RawQueryBuilderMock = {
        select: jest.fn(() => qb),
        addSelect: jest.fn(() => qb),
        where: jest.fn(() => qb),
        andWhere: jest.fn(() => qb),
        distinct: jest.fn(() => qb),
        limit: jest.fn(() => qb),
        getRawMany: jest.fn(async () => options.knownPairs),
      };
      return qb;
    }),
    count: jest.fn(async () => options.priorSessionCount ?? 0),
  };

  const insert = jest.fn(async () => undefined);
  const save = jest.fn(async () => undefined);
  const alertRepo = {
    findOne: jest.fn(async () => options.existingAlert ?? null),
    insert,
    save,
    createQueryBuilder: jest.fn((): CountQueryBuilderMock => {
      const qb: CountQueryBuilderMock = {
        where: jest.fn(() => qb),
        andWhere: jest.fn(() => qb),
        getCount: jest.fn(async () => options.recentAlertCount ?? 0),
      };
      return qb;
    }),
  };

  const config = {
    get: jest.fn((key: string) =>
      key === 'APP_URL' ? 'https://app.vewport.com' : '',
    ),
  };

  const service = new LoginAlertService(
    config as never,
    mail as never,
    refreshRepo as never,
    alertRepo as never,
  );

  const errorLogs: string[] = [];
  jest
    .spyOn(
      (service as unknown as { logger: { error: (m: string) => void } }).logger,
      'error',
    )
    .mockImplementation((message: unknown) => {
      errorLogs.push(String(message));
    });
  jest
    .spyOn(
      (service as unknown as { logger: { warn: (m: string) => void } }).logger,
      'warn',
    )
    .mockImplementation(() => undefined);
  jest
    .spyOn(
      (service as unknown as { logger: { log: (m: string) => void } }).logger,
      'log',
    )
    .mockImplementation(() => undefined);

  return { service, sendNewDeviceLoginAlert, insert, save, errorLogs };
}

describe('LoginAlertService.notifyIfUnrecognised', () => {
  it('sends an alert when the sign-in comes from a fingerprint never seen before', async () => {
    const { service, sendNewDeviceLoginAlert, insert } = makeService({
      knownPairs: [{ userAgent: CHROME_MAC, ipAddress: '203.0.113.5' }],
    });

    await service.notifyIfUnrecognised(USER, {
      userAgent: FIREFOX_WIN,
      ipAddress: '198.51.100.22',
    });

    expect(sendNewDeviceLoginAlert).toHaveBeenCalledTimes(1);
    const [to, params] = sendNewDeviceLoginAlert.mock.calls[0] as [
      string,
      {
        deviceDescription: string;
        ipAddress: string | null;
        securityUrl: string;
        firstName: string | null;
        blockedBySecondFactor: boolean;
      },
    ];
    // Addressed to the ACCOUNT OWNER, never to anything from the request.
    expect(to).toBe('owner@example.com');
    expect(params.deviceDescription).toBe('Firefox on Windows (desktop)');
    expect(params.ipAddress).toBe('198.51.100.22');
    expect(params.securityUrl).toBe('https://app.vewport.com/settings/security');
    expect(params.blockedBySecondFactor).toBe(false);
    // The rate-limit slot is claimed BEFORE the email goes out.
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('flags the email as blocked-by-2FA when that reason is given', async () => {
    const { service, sendNewDeviceLoginAlert } = makeService({
      knownPairs: [{ userAgent: CHROME_MAC, ipAddress: '203.0.113.5' }],
    });

    await service.notifyIfUnrecognised(
      USER,
      { userAgent: FIREFOX_WIN, ipAddress: '198.51.100.22' },
      { reason: 'blocked-by-2fa' },
    );

    expect(sendNewDeviceLoginAlert).toHaveBeenCalledTimes(1);
    const [, params] = sendNewDeviceLoginAlert.mock.calls[0] as [
      string,
      { blockedBySecondFactor: boolean },
    ];
    expect(params.blockedBySecondFactor).toBe(true);
  });

  it('treats a cleaned-out account (prior sessions, none active) as unrecognised and alerts', async () => {
    // Every session revoked, then a sign-in arrives: the takeover case. An
    // empty ACTIVE set with a non-empty history must alert, not stay quiet.
    const { service, sendNewDeviceLoginAlert } = makeService({
      knownPairs: [],
      priorSessionCount: 3,
    });

    await service.notifyIfUnrecognised(USER, {
      userAgent: CHROME_MAC,
      ipAddress: '203.0.113.5',
    });

    expect(sendNewDeviceLoginAlert).toHaveBeenCalledTimes(1);
  });

  it('does NOT send for a device already on file (and tolerates a browser version bump)', async () => {
    const { service, sendNewDeviceLoginAlert, insert } = makeService({
      knownPairs: [{ userAgent: CHROME_MAC, ipAddress: '203.0.113.5' }],
    });

    await service.notifyIfUnrecognised(USER, {
      // Same device + same /24, only the Chrome version moved on.
      userAgent: CHROME_MAC_NEWER,
      ipAddress: '203.0.113.77',
    });

    expect(sendNewDeviceLoginAlert).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('does NOT send on the first-ever sign-in (no prior session to compare against)', async () => {
    const { service, sendNewDeviceLoginAlert, insert } = makeService({
      knownPairs: [],
    });

    await service.notifyIfUnrecognised(USER, {
      userAgent: CHROME_MAC,
      ipAddress: '203.0.113.5',
    });

    expect(sendNewDeviceLoginAlert).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('does NOT re-send for the same new device inside the cooldown window', async () => {
    const { service, sendNewDeviceLoginAlert } = makeService({
      knownPairs: [{ userAgent: CHROME_MAC, ipAddress: '203.0.113.5' }],
      existingAlert: { lastSentAt: new Date(Date.now() - 60 * 60 * 1000) },
    });

    await service.notifyIfUnrecognised(USER, {
      userAgent: FIREFOX_WIN,
      ipAddress: '198.51.100.22',
    });

    expect(sendNewDeviceLoginAlert).not.toHaveBeenCalled();
  });

  it('re-sends once the cooldown has elapsed', async () => {
    const { service, sendNewDeviceLoginAlert, save } = makeService({
      knownPairs: [{ userAgent: CHROME_MAC, ipAddress: '203.0.113.5' }],
      existingAlert: {
        lastSentAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      },
    });

    await service.notifyIfUnrecognised(USER, {
      userAgent: FIREFOX_WIN,
      ipAddress: '198.51.100.22',
    });

    expect(sendNewDeviceLoginAlert).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('stops sending once the per-user daily burst cap is reached', async () => {
    const { service, sendNewDeviceLoginAlert } = makeService({
      knownPairs: [{ userAgent: CHROME_MAC, ipAddress: '203.0.113.5' }],
      recentAlertCount: 5,
    });

    await service.notifyIfUnrecognised(USER, {
      userAgent: FIREFOX_WIN,
      ipAddress: '198.51.100.22',
    });

    expect(sendNewDeviceLoginAlert).not.toHaveBeenCalled();
  });

  it('suppresses the email when a concurrent sign-in wins the insert race', async () => {
    const { service, sendNewDeviceLoginAlert, insert } = makeService({
      knownPairs: [{ userAgent: CHROME_MAC, ipAddress: '203.0.113.5' }],
    });
    insert.mockRejectedValueOnce(
      Object.assign(new Error('duplicate key value'), { code: '23505' }),
    );

    await service.notifyIfUnrecognised(USER, {
      userAgent: FIREFOX_WIN,
      ipAddress: '198.51.100.22',
    });

    expect(sendNewDeviceLoginAlert).not.toHaveBeenCalled();
  });

  it('excludes the refresh-token row created by this very sign-in', async () => {
    // Only pair on file is THIS request's own row. Without the exclusion it
    // would look already-known and no alert would ever fire.
    const { service } = makeService({
      knownPairs: [{ userAgent: FIREFOX_WIN, ipAddress: '198.51.100.22' }],
    });
    const refreshRepo = (
      service as unknown as {
        refreshRepo: { createQueryBuilder: jest.Mock };
      }
    ).refreshRepo;

    await service.notifyIfUnrecognised(
      USER,
      { userAgent: FIREFOX_WIN, ipAddress: '198.51.100.22' },
      { excludeRefreshTokenId: 'refresh-row-1' },
    );

    const qb = refreshRepo.createQueryBuilder.mock.results[0]?.value as {
      andWhere: jest.Mock;
    };
    expect(qb.andWhere).toHaveBeenCalledWith('rt.id != :excludeRefreshTokenId', {
      excludeRefreshTokenId: 'refresh-row-1',
    });
  });
});

describe('LoginAlertService.scheduleAlert — never breaks the sign-in', () => {
  it('does not reject when the mail transport throws, and logs the failure', async () => {
    const { service, sendNewDeviceLoginAlert, errorLogs } = makeService({
      knownPairs: [{ userAgent: CHROME_MAC, ipAddress: '203.0.113.5' }],
      sendImpl: async (): Promise<void> => {
        throw new Error('SMTP 421 service unavailable');
      },
    });

    // scheduleAlert is synchronous and returns void — the sign-in path never
    // awaits it, so a mail outage cannot surface as a failed login.
    expect(
      service.scheduleAlert(USER, {
        userAgent: FIREFOX_WIN,
        ipAddress: '198.51.100.22',
      }),
    ).toBeUndefined();

    // Drain the microtask queue so the fire-and-forget task settles.
    await new Promise((resolve) => setImmediate(resolve));

    expect(sendNewDeviceLoginAlert).toHaveBeenCalledTimes(1);
    expect(errorLogs.some((m) => m.includes('SMTP 421'))).toBe(true);
  });

  it('does not reject when the novelty lookup itself fails (DB unreachable)', async () => {
    const { service, errorLogs } = makeService({ knownPairs: [] });
    (
      service as unknown as { refreshRepo: { createQueryBuilder: jest.Mock } }
    ).refreshRepo.createQueryBuilder.mockImplementationOnce(() => {
      throw new Error('connection terminated unexpectedly');
    });

    expect(
      service.scheduleAlert(USER, {
        userAgent: FIREFOX_WIN,
        ipAddress: '198.51.100.22',
      }),
    ).toBeUndefined();

    await new Promise((resolve) => setImmediate(resolve));

    expect(errorLogs.some((m) => m.includes('connection terminated'))).toBe(
      true,
    );
  });
});
