import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_API_URL', 'https://api.example.invalid:8443/v1');
  vi.stubEnv('VITE_WS_URL', 'wss://api.example.invalid:8443');
  vi.stubEnv('VITE_PORTAL_URL', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('player pairing destination authority', () => {
  it('keeps the explicit dashboard port in manual instructions and the QR origin', async () => {
    vi.stubEnv('VITE_PORTAL_URL', 'http://127.0.0.1:4401');
    const { env } = await import('../env');
    expect(env.portalHost).toBe('127.0.0.1:4401');
    expect(env.portalOrigin).toBe('http://127.0.0.1:4401');
    expect(env.apiHost).toBe('api.example.invalid');
  });

  it('keeps conventional HTTPS destinations unchanged and omits the default port', async () => {
    vi.stubEnv('VITE_PORTAL_URL', 'https://app.example.invalid:443/settings?ignored=yes');
    const { env } = await import('../env');
    expect(env.portalHost).toBe('app.example.invalid');
    expect(env.portalOrigin).toBe('https://app.example.invalid');
  });

  it('preserves a nondefault port in the API-derived host and origin', async () => {
    const { env } = await import('../env');
    expect(env.portalHost).toBe('example.invalid:8443');
    expect(env.portalOrigin).toBe('https://example.invalid:8443');
  });

  it('preserves IPv6 brackets and the explicit dashboard port', async () => {
    vi.stubEnv('VITE_PORTAL_URL', 'http://[::1]:4401');
    const { env } = await import('../env');
    expect(env.portalHost).toBe('[::1]:4401');
    expect(env.portalOrigin).toBe('http://[::1]:4401');
  });

  it('uses the configured API-derived destination when the portal override is malformed', async () => {
    vi.stubEnv('VITE_PORTAL_URL', 'invalid destination');
    const { env } = await import('../env');
    expect(env.portalHost).toBe('example.invalid:8443');
    expect(env.portalOrigin).toBe('https://example.invalid:8443');
  });
});
