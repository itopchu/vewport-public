import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { envSchema, validateEnv } from '../app.config';

/**
 * Unit tests for {@link validateEnv}.
 *
 * Focus: the production-only placeholder-secret guard. The Zod schema
 * already length-checks JWT_SECRET / JWT_REFRESH_SECRET (min 32 chars),
 * but the 60-char `.env.example` placeholder slips through that check —
 * `validateEnv` must reject it when `NODE_ENV=production`.
 *
 * Plain object inputs, no real `process.env` — mirrors the in-memory
 * fixture style of `widgets.service.spec.ts`.
 */

/**
 * Test fixtures are GENERATED per run rather than committed as literals:
 * a secret-shaped string in the repo trips secret scanners (alert fatigue)
 * and invites copy-paste into a real .env, where a public value would be a
 * known key. Only the SHAPE matters to these tests — length above the
 * schema floor and no placeholder marker.
 */
const randomHex = (bytes: number): string =>
  randomBytes(bytes).toString('hex');

/** A 40-char unique secret — passes the schema and is not a placeholder. */
const TEST_JWT_SECRET = randomHex(20);
/** A 44-char alternate so the two secrets differ. */
const TEST_REFRESH_SECRET = randomHex(22);

/** The verbatim placeholder shipped in `.env.example` (60 chars). */
const ENV_EXAMPLE_PLACEHOLDER =
  'your-super-secret-jwt-key-change-in-production-min-32-chars';

/** A 40-char unique unsubscribe key — passes the production guard. */
const TEST_UNSUBSCRIBE_SECRET = randomHex(20);

/**
 * The committed schema default for `UNSUBSCRIBE_SECRET`. Exactly 32 chars,
 * so a length floor alone can NOT catch it — only the placeholder marker
 * does. That is what makes the marker test a real negative check.
 */
const UNSUBSCRIBE_DEV_DEFAULT = 'dev-unsubscribe-secret-change-me';

/**
 * Builds a complete, schema-valid env object. Every field without a
 * default and not marked optional must be present or `safeParse` fails
 * before the placeholder guard is ever reached.
 */
function baseEnv(overrides: Record<string, string> = {}): Record<string, unknown> {
  return {
    NODE_ENV: 'production',
    APP_URL: 'https://app.example.com',
    API_URL: 'https://api.example.com',
    PLAYER_URL: 'https://play.example.com',
    DB_HOST: 'db',
    DB_NAME: 'vewport',
    DB_USER: 'sc',
    DB_PASSWORD: 'dbpass',
    REDIS_HOST: 'redis',
    JWT_SECRET: TEST_JWT_SECRET,
    JWT_REFRESH_SECRET: TEST_REFRESH_SECRET,
    STORAGE_BUCKET: 'vewport-media',
    STORAGE_ACCESS_KEY: 'access-key',
    STORAGE_SECRET_KEY: 'secret-key',
    CORS_ORIGINS: 'https://app.example.com',
    UNSUBSCRIBE_SECRET: TEST_UNSUBSCRIBE_SECRET,
    ...overrides,
  };
}

describe('validateEnv — placeholder JWT secret guard', () => {
  it.each([
    ['MEDIA_DISPATCH_INTERVAL_MS', '999'], ['MEDIA_DISPATCH_BATCH_SIZE', '0'],
    ['MEDIA_DISPATCH_IO_TIMEOUT_MS', '10001'], ['MEDIA_DISPATCH_MAX_ATTEMPTS', '0'],
    ['MEDIA_DISPATCH_RETRY_BASE_MS', '60001'], ['MEDIA_DISPATCH_RETRY_MAX_MS', '59999'],
  ])('refuses an unbounded processing dispatch setting %s=%s', (key, value) => {
    expect(envSchema.safeParse(baseEnv({ [key]: value })).success).toBe(false);
  });
  it.each([['true', true], ['false', false], ['', undefined], [undefined, undefined]] as const)('parses explicit S3 addressing %s without changing the legacy fallback', (value, expected) => {
    const result = envSchema.parse({ ...baseEnv(), STORAGE_FORCE_PATH_STYLE: value });
    expect(result.STORAGE_FORCE_PATH_STYLE).toBe(expected);
    expect(result.STORAGE_DRIVER).toBe('minio');
    expect(result.STORAGE_HEALTH_TIMEOUT_MS).toBe(3000);
  });
  it.each(['yes', '1', 'TRUE', 'false\n'])('refuses ambiguous S3 addressing %j', value => {
    expect(envSchema.safeParse(baseEnv({ STORAGE_FORCE_PATH_STYLE: value })).success).toBe(false);
  });
  it.each(['0', '99', '30001', '3.5', 'NaN'])('refuses an unbounded storage health timeout %s', value => {
    expect(envSchema.safeParse(baseEnv({ STORAGE_HEALTH_TIMEOUT_MS: value })).success).toBe(false);
  });
  it('rejects widget leases that cannot outlast bounded storage I/O', () => {
    const result = envSchema.safeParse(baseEnv({ WIDGET_BUNDLE_INSTALL_LEASE_MS: '60000', WIDGET_BUNDLE_IO_TIMEOUT_MS: '30000' }));
    expect(result.success).toBe(false);
    if (result.success) throw new Error('Expected invalid lease configuration');
    expect(result.error.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['WIDGET_BUNDLE_INSTALL_LEASE_MS'], message: expect.stringMatching(/lease must exceed/i) }),
    ]));
  });

  it('keeps reservation validity within retention and refuses unbounded sweep/admission configuration', () => {
    const defaults = envSchema.parse(baseEnv());
    expect(defaults.AGENT_OPERATION_TTL_SECONDS).toBeLessThanOrEqual(defaults.AGENT_OPERATION_RETENTION_SECONDS);
    const invalid: Array<Record<string, string>> = [{ AGENT_OPERATION_TTL_SECONDS: '0' }, { AGENT_OPERATION_TTL_SECONDS: '86401' },
      { AGENT_OPERATION_RETENTION_SECONDS: '60' }, { AGENT_OPERATION_MAX_ACTIVE: 'Infinity' },
      { AGENT_OPERATION_MAX_RETAINED: '1.5' }, { AGENT_OPERATION_SWEEP_BATCH_SIZE: '1001' }];
    for (const overrides of invalid) {
      expect(envSchema.safeParse(baseEnv(overrides)).success).toBe(false);
    }
  });

  it('bounds the cleanup key budget in configuration', () => {
    const result = envSchema.safeParse(baseEnv({ MEDIA_CLEANUP_KEYS_PER_SWEEP: '1001' }));
    expect(result.success).toBe(false);
    if (result.success) throw new Error('Expected invalid cleanup budget');
    expect(result.error.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['MEDIA_CLEANUP_KEYS_PER_SWEEP'] }),
    ]));
  });
  it('throws in production when JWT_SECRET is the .env.example placeholder', () => {
    expect(() =>
      validateEnv(baseEnv({ JWT_SECRET: ENV_EXAMPLE_PLACEHOLDER })),
    ).toThrow(/insecure JWT secret/i);
  });

  it('throws in production when JWT_REFRESH_SECRET is the placeholder', () => {
    expect(() =>
      validateEnv(baseEnv({ JWT_REFRESH_SECRET: ENV_EXAMPLE_PLACEHOLDER })),
    ).toThrow(/insecure JWT secret/i);
  });

  it('throws in production for a secret containing "change-in-production"', () => {
    expect(() =>
      validateEnv(
        baseEnv({
          JWT_SECRET: 'prefix-change-in-production-suffix-padding-32c',
        }),
      ),
    ).toThrow(/insecure JWT secret/i);
  });

  it('throws in production for a secret containing "your-super-secret"', () => {
    expect(() =>
      validateEnv(
        baseEnv({
          JWT_SECRET: 'YOUR-SUPER-SECRET-and-then-some-more-padding-x',
        }),
      ),
    ).toThrow(/insecure JWT secret/i);
  });

  it('detects the placeholder marker case-insensitively', () => {
    expect(() =>
      validateEnv(
        baseEnv({
          JWT_SECRET: 'CHANGE-IN-PRODUCTION-uppercase-marker-padding-32',
        }),
      ),
    ).toThrow(/insecure JWT secret/i);
  });

  it('passes in production with real, non-placeholder secrets', () => {
    const result = validateEnv(baseEnv());
    expect(result.NODE_ENV).toBe('production');
    expect(result.JWT_SECRET).toBe(TEST_JWT_SECRET);
    expect(result.JWT_REFRESH_SECRET).toBe(TEST_REFRESH_SECRET);
  });

  it('does NOT reject the placeholder outside production (development)', () => {
    const result = validateEnv(
      baseEnv({
        NODE_ENV: 'development',
        JWT_SECRET: ENV_EXAMPLE_PLACEHOLDER,
        JWT_REFRESH_SECRET: ENV_EXAMPLE_PLACEHOLDER,
      }),
    );
    expect(result.NODE_ENV).toBe('development');
    expect(result.JWT_SECRET).toBe(ENV_EXAMPLE_PLACEHOLDER);
  });

  it('does NOT reject the placeholder outside production (test)', () => {
    const result = validateEnv(
      baseEnv({
        NODE_ENV: 'test',
        JWT_SECRET: ENV_EXAMPLE_PLACEHOLDER,
      }),
    );
    expect(result.NODE_ENV).toBe('test');
  });

  it('still fails the schema check for a too-short secret', () => {
    // A sub-32-char secret is caught by the Zod min(32) length rule
    // before the placeholder guard runs.
    expect(() =>
      validateEnv(baseEnv({ JWT_SECRET: 'too-short' })),
    ).toThrow(/Environment validation failed/i);
  });
});

describe('validateEnv — UNSUBSCRIBE_SECRET production guard', () => {
  it('throws in production when the committed dev default is in use', () => {
    // The schema DEFAULTS to this value when the variable is unset, which is
    // exactly how the forgeable key reached production once. Both the
    // explicit value and the unset-therefore-defaulted case must refuse boot.
    expect(() =>
      validateEnv(baseEnv({ UNSUBSCRIBE_SECRET: UNSUBSCRIBE_DEV_DEFAULT })),
    ).toThrow(/insecure UNSUBSCRIBE_SECRET/i);
  });

  it('throws in production when the variable is simply unset (schema default kicks in)', () => {
    const env = baseEnv();
    delete (env as Record<string, unknown>).UNSUBSCRIBE_SECRET;
    expect(() => validateEnv(env)).toThrow(/insecure UNSUBSCRIBE_SECRET/i);
  });

  it('throws in production for a secret under 32 characters', () => {
    expect(() =>
      validateEnv(baseEnv({ UNSUBSCRIBE_SECRET: 'short-but-unique-key' })),
    ).toThrow(/insecure UNSUBSCRIBE_SECRET/i);
  });

  it('passes in production with a real 32+ char secret', () => {
    const result = validateEnv(baseEnv());
    expect(result.UNSUBSCRIBE_SECRET).toBe(TEST_UNSUBSCRIBE_SECRET);
  });

  it('keeps the dev default working outside production', () => {
    const result = validateEnv(
      baseEnv({ NODE_ENV: 'development', UNSUBSCRIBE_SECRET: UNSUBSCRIBE_DEV_DEFAULT }),
    );
    expect(result.UNSUBSCRIBE_SECRET).toBe(UNSUBSCRIBE_DEV_DEFAULT);
  });
});

describe('validateEnv — PLAYER_HEARTBEAT_INTERVAL_SECONDS (Phase 3.3)', () => {
  it('defaults to 30 when unset', () => {
    const result = validateEnv(baseEnv());
    expect(result.PLAYER_HEARTBEAT_INTERVAL_SECONDS).toBe(30);
  });

  it('accepts the 60s hard cap', () => {
    const result = validateEnv(
      baseEnv({
        PLAYER_HEARTBEAT_INTERVAL_SECONDS: '60',
        // 3 × 60s = 180s of grace required.
        OFFLINE_GRACE_MS: '180000',
      }),
    );
    expect(result.PLAYER_HEARTBEAT_INTERVAL_SECONDS).toBe(60);
  });

  it('rejects a cadence of 61 (above the hard cap)', () => {
    expect(() =>
      validateEnv(baseEnv({ PLAYER_HEARTBEAT_INTERVAL_SECONDS: '61' })),
    ).toThrow(/Environment validation failed/i);
  });

  it('rejects a cadence below the 10s floor', () => {
    expect(() =>
      validateEnv(baseEnv({ PLAYER_HEARTBEAT_INTERVAL_SECONDS: '9' })),
    ).toThrow(/Environment validation failed/i);
  });

  it('rejects OFFLINE_GRACE_MS < 3 × cadence when the cadence is explicitly set', () => {
    // 60s cadence needs ≥180s grace; the 90s default no longer covers 3
    // missed beats — boot must fail fast instead of mis-detecting offline.
    expect(() =>
      validateEnv(
        baseEnv({
          NODE_ENV: 'development',
          PLAYER_HEARTBEAT_INTERVAL_SECONDS: '60',
          OFFLINE_GRACE_MS: '90000',
        }),
      ),
    ).toThrow(/OFFLINE_GRACE_MS must be ≥ 3 × PLAYER_HEARTBEAT_INTERVAL_SECONDS/);
  });

  it('enforces the grace floor in production even with the DEFAULT cadence', () => {
    // Default 30s cadence → 90s minimum grace; 60s grace must refuse boot.
    expect(() =>
      validateEnv(baseEnv({ OFFLINE_GRACE_MS: '60000' })),
    ).toThrow(/OFFLINE_GRACE_MS must be ≥ 3 × PLAYER_HEARTBEAT_INTERVAL_SECONDS/);
  });

  it('passes production defaults exactly at the boundary (90s grace = 3 × 30s)', () => {
    const result = validateEnv(baseEnv());
    expect(result.OFFLINE_GRACE_MS).toBe(90_000);
  });

  it('keeps the documented Playwright e2e recipe working: a lowered grace with the cadence left DEFAULT boots in dev', () => {
    // `OFFLINE_GRACE_MS=5000 OFFLINE_GRACE_INTERVAL_MS=2000` (.env.example) —
    // the deliberate sub-10s e2e override must not be rejected when the
    // cadence knob was never touched.
    const result = validateEnv(
      baseEnv({
        NODE_ENV: 'development',
        OFFLINE_GRACE_MS: '5000',
        OFFLINE_GRACE_INTERVAL_MS: '2000',
      }),
    );
    expect(result.OFFLINE_GRACE_MS).toBe(5000);
  });
});

describe('validateEnv — bounded static widget preparation', () => {
  it('defaults to two preparations with bounded bytes, references and deadline', () => {
    const result = validateEnv(baseEnv());
    expect(result.WIDGET_BUNDLE_PREPARE_CONCURRENCY).toBe(2);
    expect(result.WIDGET_BUNDLE_PREPARE_TIMEOUT_MS).toBe(5000);
    expect(result.WIDGET_BUNDLE_MAX_PREPARED_BYTES).toBe(15 * 1024 * 1024);
  });
  it.each([
    ['WIDGET_BUNDLE_PREPARE_CONCURRENCY', '5'], ['WIDGET_BUNDLE_PREPARE_TIMEOUT_MS', '15001'],
    ['WIDGET_BUNDLE_MAX_ENTRY_BYTES', '0'], ['WIDGET_BUNDLE_MAX_PREPARED_BYTES', '0'],
    ['WIDGET_BUNDLE_MAX_PREPARE_REFERENCES', '0'],
  ])('rejects an unsafe %s setting', (key, value) => {
    expect(envSchema.safeParse(baseEnv({ [key]: value })).success).toBe(false);
  });
});

describe('validateEnv — TRANSCODE_THREADS (Phase 4.3 transcode guardrail)', () => {
  it('defaults to 2 when unset (bounds one encode to ~2 cores)', () => {
    const result = validateEnv(baseEnv());
    expect(result.TRANSCODE_THREADS).toBe(2);
  });

  it('coerces a string env value to an int', () => {
    const result = validateEnv(baseEnv({ TRANSCODE_THREADS: '4' }));
    expect(result.TRANSCODE_THREADS).toBe(4);
  });

  it('rejects 0 (min 1 — a zero-thread encode is nonsense config)', () => {
    expect(() =>
      validateEnv(baseEnv({ TRANSCODE_THREADS: '0' })),
    ).toThrow(/Environment validation failed/i);
  });

  it('rejects 17 (max 16 — the cap must stay a cap)', () => {
    expect(() =>
      validateEnv(baseEnv({ TRANSCODE_THREADS: '17' })),
    ).toThrow(/Environment validation failed/i);
  });

  it('rejects a non-integer value', () => {
    expect(() =>
      validateEnv(baseEnv({ TRANSCODE_THREADS: '2.5' })),
    ).toThrow(/Environment validation failed/i);
  });
});

describe('immutable image operational resource budgets',()=>{
  it.each(['AGENT_MEDIA_MAX_DOWNLOAD_BYTES','AGENT_MEDIA_MAX_STORED_BYTES','AGENT_MEDIA_MAX_PIXELS',
    'AGENT_MEDIA_MAX_DIMENSION','AGENT_MEDIA_DOWNLOAD_TIMEOUT_MS','AGENT_MEDIA_PROCESS_TIMEOUT_SECONDS',
    'AGENT_MEDIA_PUT_TIMEOUT_MS','AGENT_MEDIA_LOCAL_CONCURRENCY','AGENT_MEDIA_MAX_PENDING_PER_ORG'])(
    'rejects an unlimited/disabled %s=0 configuration',key=>{
      expect(envSchema.safeParse(baseEnv({[key]:'0'})).success).toBe(false);
    },
  );
  it('requires the attempt validity to exceed download/decode/PUT budgets',()=>{
    const result=envSchema.safeParse(baseEnv({AGENT_MEDIA_ATTEMPT_TTL_SECONDS:'60'}));
    expect(result.success).toBe(false);
    if(!result.success)expect(result.error.issues.some(issue=>issue.path.includes('AGENT_MEDIA_ATTEMPT_TTL_SECONDS'))).toBe(true);
  });
  it('bounds concurrency and decoder amplification independently of license/screen entitlements',()=>{
    expect(envSchema.safeParse(baseEnv({AGENT_MEDIA_LOCAL_CONCURRENCY:'5'})).success).toBe(false);
    expect(envSchema.safeParse(baseEnv({AGENT_MEDIA_MAX_PIXELS:String(33*1024*1024)})).success).toBe(false);
    expect(envSchema.safeParse(baseEnv()).success).toBe(true);
  });
});


describe('rate-check Redis timeout configuration', () => {
  it('keeps a finite default and accepts bounded operator overrides', () => {
    expect(envSchema.parse(baseEnv()).THROTTLE_REDIS_TIMEOUT_MS).toBe(1500);
    expect(envSchema.parse(baseEnv({ THROTTLE_REDIS_TIMEOUT_MS: '100' })).THROTTLE_REDIS_TIMEOUT_MS).toBe(100);
    expect(envSchema.parse(baseEnv({ THROTTLE_REDIS_TIMEOUT_MS: '10000' })).THROTTLE_REDIS_TIMEOUT_MS).toBe(10_000);
  });

  it.each(['0', '99', '10001', 'Infinity', '1.5'])(
    'refuses an unbounded or invalid rate-check timeout %s', value => {
      expect(envSchema.safeParse(baseEnv({ THROTTLE_REDIS_TIMEOUT_MS: value })).success).toBe(false);
    },
  );
});

describe('shared Redis shutdown timeout configuration', () => {
  it('keeps a finite default and accepts bounded operator overrides', () => {
    expect(envSchema.parse(baseEnv()).REDIS_SHUTDOWN_TIMEOUT_MS).toBe(1500);
    expect(envSchema.parse(baseEnv({ REDIS_SHUTDOWN_TIMEOUT_MS: '100' })).REDIS_SHUTDOWN_TIMEOUT_MS).toBe(100);
    expect(envSchema.parse(baseEnv({ REDIS_SHUTDOWN_TIMEOUT_MS: '10000' })).REDIS_SHUTDOWN_TIMEOUT_MS).toBe(10_000);
  });

  it.each(['0', '99', '10001', 'Infinity', '1.5'])(
    'refuses an unbounded or invalid shared shutdown timeout %s', value => {
      expect(envSchema.safeParse(baseEnv({ REDIS_SHUTDOWN_TIMEOUT_MS: value })).success).toBe(false);
    },
  );
});
