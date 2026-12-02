import 'reflect-metadata';
import {
  buildCorsOriginValidator,
  parseCorsOrigins,
} from '../cors.helper';

interface CallbackResult {
  err: Error | null;
  allowed: boolean | string | RegExp | (string | RegExp)[] | undefined;
}

function captureCallback(): {
  cb: (err: Error | null, allowed?: CallbackResult['allowed']) => void;
  result: () => CallbackResult;
} {
  let captured: CallbackResult | undefined;
  const cb = (err: Error | null, allowed?: CallbackResult['allowed']): void => {
    captured = { err, allowed };
  };
  return {
    cb,
    result: (): CallbackResult => {
      if (!captured) {
        throw new Error('callback was not invoked');
      }
      return captured;
    },
  };
}

describe('parseCorsOrigins', () => {
  it('returns wildcard for undefined / null / empty', () => {
    expect(parseCorsOrigins(undefined)).toBe('*');
    expect(parseCorsOrigins(null)).toBe('*');
    expect(parseCorsOrigins('')).toBe('*');
    expect(parseCorsOrigins('   ')).toBe('*');
    expect(parseCorsOrigins([])).toBe('*');
  });

  it('returns wildcard for literal "*" (string and array forms)', () => {
    expect(parseCorsOrigins('*')).toBe('*');
    expect(parseCorsOrigins('  *  ')).toBe('*');
    expect(parseCorsOrigins(['*'])).toBe('*');
  });

  it('parses comma-separated origins with whitespace trimming', () => {
    expect(
      parseCorsOrigins(' https://a.test , https://b.test ,  https://c.test '),
    ).toEqual(['https://a.test', 'https://b.test', 'https://c.test']);
  });

  it('drops empty entries from comma-separated input', () => {
    expect(parseCorsOrigins('https://a.test,, ,https://b.test')).toEqual([
      'https://a.test',
      'https://b.test',
    ]);
  });

  it('accepts a pre-parsed array (Zod transform output)', () => {
    expect(
      parseCorsOrigins(['https://a.test', 'https://b.test']),
    ).toEqual(['https://a.test', 'https://b.test']);
  });
});

describe('buildCorsOriginValidator', () => {
  it('wildcard input allows any origin', () => {
    const validator = buildCorsOriginValidator('*');
    const a = captureCallback();
    validator('https://anywhere.test', a.cb);
    expect(a.result()).toEqual({ err: null, allowed: true });

    const b = captureCallback();
    validator('https://evil.test', b.cb);
    expect(b.result()).toEqual({ err: null, allowed: true });
  });

  it('allowlist match returns true for permitted origin', () => {
    const validator = buildCorsOriginValidator(
      'https://app.example.com,https://vewport.com',
    );
    const cap = captureCallback();
    validator('https://app.example.com', cap.cb);
    expect(cap.result()).toEqual({ err: null, allowed: true });
  });

  it('allowlist miss resolves false (no error, no header)', () => {
    const validator = buildCorsOriginValidator('https://app.example.com');
    const cap = captureCallback();
    validator('https://evil.example.com', cap.cb);
    expect(cap.result()).toEqual({ err: null, allowed: false });
  });

  it('no-Origin requests (server-to-server) always allowed', () => {
    const validator = buildCorsOriginValidator(
      'https://app.example.com',
    );

    const undef = captureCallback();
    validator(undefined, undef.cb);
    expect(undef.result()).toEqual({ err: null, allowed: true });

    const empty = captureCallback();
    validator('', empty.cb);
    expect(empty.result()).toEqual({ err: null, allowed: true });
  });

  it('accepts pre-parsed array input from Zod transform', () => {
    const validator = buildCorsOriginValidator([
      'https://a.test',
      'https://b.test',
    ]);

    const hit = captureCallback();
    validator('https://b.test', hit.cb);
    expect(hit.result()).toEqual({ err: null, allowed: true });

    const miss = captureCallback();
    validator('https://c.test', miss.cb);
    expect(miss.result()).toEqual({ err: null, allowed: false });
  });
});
