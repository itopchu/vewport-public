import { resolveCallbackUrl } from '../callback-url.util';

describe('resolveCallbackUrl', () => {
  it('uses the configured override when non-empty', () => {
    expect(
      resolveCallbackUrl('https://override.test/cb', 'https://api.vewport.com', '/v1/auth/google/callback'),
    ).toBe('https://override.test/cb');
  });

  it('falls back when the override is undefined', () => {
    expect(resolveCallbackUrl(undefined, 'https://api.vewport.com', '/v1/auth/google/callback')).toBe(
      'https://api.vewport.com/v1/auth/google/callback',
    );
  });

  it('falls back when the override is an EMPTY STRING (compose ${VAR:-} passthrough)', () => {
    expect(resolveCallbackUrl('', 'https://api.vewport.com', '/v1/auth/google/callback')).toBe(
      'https://api.vewport.com/v1/auth/google/callback',
    );
  });

  it('strips a trailing slash from the api url before joining', () => {
    expect(resolveCallbackUrl('', 'https://api.vewport.com/', '/v1/auth/github/callback')).toBe(
      'https://api.vewport.com/v1/auth/github/callback',
    );
  });
});
