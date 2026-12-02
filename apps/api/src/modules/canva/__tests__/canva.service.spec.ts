import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import type { SecretCipher } from '../../../common/crypto/secret-cipher.service';
import type { MediaService } from '../../media/media.service';
import { CanvaService } from '../canva.service';
import type { CanvaConnection } from '../entities/canva-connection.entity';

function makeConfig(values: Partial<Record<string, string>>): ConfigService<EnvConfig, true> {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
}

function makeCipher(configured: boolean): SecretCipher {
  return {
    isConfigured: () => configured,
    encrypt: (v: string) => 'enc(' + v + ')',
    decrypt: (v: string) => v.replace(/^enc\(|\)$/g, ''),
    mask: (v: string) => v.slice(0, 3) + '…',
  } as unknown as SecretCipher;
}

interface RedisCaptures {
  sets: Array<{ key: string; value: string }>;
}

function makeRedis(captures: RedisCaptures): Redis {
  return {
    async set(key: string, value: string): Promise<'OK'> {
      captures.sets.push({ key, value });
      return 'OK';
    },
    async get(): Promise<string | null> {
      return null;
    },
    async del(): Promise<number> {
      return 1;
    },
  } as unknown as Redis;
}

function makeRepo(row: CanvaConnection | null): Repository<CanvaConnection> {
  return {
    findOne: async (): Promise<CanvaConnection | null> => row,
    create: (o: Partial<CanvaConnection>) => o as CanvaConnection,
    save: async (o: CanvaConnection) => o,
  } as unknown as Repository<CanvaConnection>;
}

const media = {} as unknown as MediaService;

describe('CanvaService — env gating (dark posture)', () => {
  it('reports disabled + not-connected when credentials are absent', async () => {
    const service = new CanvaService(
      makeConfig({}),
      makeRedis({ sets: [] }),
      makeCipher(false),
      makeRepo(null),
      media,
    );
    expect(service.isEnabled()).toBe(false);
    await expect(service.getStatus('org-1')).resolves.toEqual({
      enabled: false,
      connected: false,
    });
  });

  it('throws "not configured" on connect when credentials are absent', async () => {
    const service = new CanvaService(
      makeConfig({}),
      makeRedis({ sets: [] }),
      makeCipher(false),
      makeRepo(null),
      media,
    );
    await expect(service.buildAuthorizeUrl('org-1', 'user-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('stays disabled when the cipher (for token at-rest encryption) is unconfigured', () => {
    const service = new CanvaService(
      makeConfig({ CANVA_CLIENT_ID: 'cid', CANVA_CLIENT_SECRET: 'sec' }),
      makeRedis({ sets: [] }),
      makeCipher(false),
      makeRepo(null),
      media,
    );
    expect(service.isEnabled()).toBe(false);
  });
});

describe('CanvaService — enabled', () => {
  const fullConfig = makeConfig({
    CANVA_CLIENT_ID: 'client-123',
    CANVA_CLIENT_SECRET: 'secret-456',
    API_URL: 'https://api.vewport.test',
  });

  it('builds a PKCE authorize URL and stashes the verifier under the state', async () => {
    const captures: RedisCaptures = { sets: [] };
    const service = new CanvaService(
      fullConfig,
      makeRedis(captures),
      makeCipher(true),
      makeRepo(null),
      media,
    );
    const url = await service.buildAuthorizeUrl('org-1', 'user-1');
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe(
      'https://www.canva.com/api/oauth/authorize',
    );
    expect(parsed.searchParams.get('response_type')).toBe('code');
    expect(parsed.searchParams.get('client_id')).toBe('client-123');
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsed.searchParams.get('code_challenge')).toBeTruthy();
    expect(parsed.searchParams.get('redirect_uri')).toBe(
      'https://api.vewport.test/v1/canva/callback',
    );
    const state = parsed.searchParams.get('state');
    expect(state).toBeTruthy();
    // The PKCE verifier was stashed under the state key (TTL set by the call).
    expect(captures.sets[0]?.key).toBe('canva:oauth:state:' + state);
    const stashed = JSON.parse(captures.sets[0]?.value ?? '{}');
    expect(stashed.orgId).toBe('org-1');
    expect(stashed.userId).toBe('user-1');
    expect(typeof stashed.verifier).toBe('string');
  });

  it('reports connected with timestamps when a stored grant exists', async () => {
    const row = {
      organizationId: 'org-1',
      createdAt: new Date('2026-06-10T10:00:00.000Z'),
      expiresAt: new Date('2026-06-10T14:00:00.000Z'),
    } as CanvaConnection;
    const service = new CanvaService(
      fullConfig,
      makeRedis({ sets: [] }),
      makeCipher(true),
      makeRepo(row),
      media,
    );
    await expect(service.getStatus('org-1')).resolves.toEqual({
      enabled: true,
      connected: true,
      connectedAt: '2026-06-10T10:00:00.000Z',
      expiresAt: '2026-06-10T14:00:00.000Z',
    });
  });
});
