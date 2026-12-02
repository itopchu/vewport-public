import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { DataSourceAuthType } from '@vewport/shared-types';
import type { SecretCipher } from '../../../common/crypto/secret-cipher.service';
import { DataSourcesService } from '../data-sources.service';
import type { DataSource } from '../entities/data-source.entity';

function makeCipher(): SecretCipher {
  return {
    isConfigured: () => true,
    encrypt: (v: string) => 'enc(' + v + ')',
    decrypt: (v: string) => v.replace(/^enc\(|\)$/g, ''),
    mask: (v: string) => v.slice(0, 3) + '…',
  } as unknown as SecretCipher;
}

function makeRepo(rows: DataSource[]): Repository<DataSource> {
  return {
    create: (o: Partial<DataSource>) =>
      ({ ...o, createdAt: new Date(), updatedAt: new Date() }) as DataSource,
    save: async (o: DataSource) => {
      const idx = rows.findIndex((r) => r.id === o.id);
      if (idx >= 0) rows[idx] = o;
      else rows.push(o);
      return o;
    },
    find: async () => rows,
    findOne: async ({ where }: { where: { id: string; organizationId: string } }) =>
      rows.find(
        (r) => r.id === where.id && r.organizationId === where.organizationId,
      ) ?? null,
    remove: async (o: DataSource) => {
      const idx = rows.indexOf(o);
      if (idx >= 0) rows.splice(idx, 1);
      return o;
    },
  } as unknown as Repository<DataSource>;
}

describe('DataSourcesService', () => {
  it('creates a bearer-authenticated source, encrypts the secret, and hides it in the summary', async () => {
    const rows: DataSource[] = [];
    const service = new DataSourcesService(makeRepo(rows), makeCipher());
    const summary = await service.create('org-1', 'user-1', {
      name: 'Prod KPIs',
      kind: 'json',
      url: 'https://api.example.com/kpis.json',
      rowsPath: 'data',
      authType: DataSourceAuthType.BEARER,
      secret: 'super-secret-token',
    });
    expect(summary.name).toBe('Prod KPIs');
    expect(summary.authType).toBe('bearer');
    expect(summary.hasSecret).toBe(true);
    expect(summary.secretHint).toBe('sup…');
    // The summary NEVER carries the secret.
    expect(JSON.stringify(summary)).not.toContain('super-secret-token');
    // It IS encrypted at rest.
    expect(rows[0]?.secretCiphertext).toBe('enc(super-secret-token)');
  });

  it('resolves a bearer source to config + an Authorization header with the decrypted secret', async () => {
    const rows: DataSource[] = [];
    const service = new DataSourcesService(makeRepo(rows), makeCipher());
    const summary = await service.create('org-1', 'user-1', {
      name: 'KPIs',
      kind: 'json',
      url: 'https://api.example.com/kpis.json',
      authType: DataSourceAuthType.BEARER,
      secret: 'tok123',
    });
    const resolved = await service.resolve('org-1', summary.id);
    expect(resolved.config.url).toBe('https://api.example.com/kpis.json');
    expect(resolved.authHeader).toEqual({
      name: 'Authorization',
      value: 'Bearer tok123',
    });
  });

  it('resolves a header-auth source to its custom header', async () => {
    const rows: DataSource[] = [];
    const service = new DataSourcesService(makeRepo(rows), makeCipher());
    const summary = await service.create('org-1', 'user-1', {
      name: 'X-Key source',
      kind: 'csv',
      url: 'https://example.com/data.csv',
      authType: DataSourceAuthType.HEADER,
      authHeaderName: 'X-Api-Key',
      secret: 'k-99',
    });
    const resolved = await service.resolve('org-1', summary.id);
    expect(resolved.authHeader).toEqual({ name: 'X-Api-Key', value: 'k-99' });
  });

  it('rejects header auth without a header name, and non-none auth without a secret', async () => {
    const service = new DataSourcesService(makeRepo([]), makeCipher());
    await expect(
      service.create('org-1', 'u', {
        name: 'bad',
        kind: 'csv',
        url: 'https://example.com/a.csv',
        authType: DataSourceAuthType.HEADER,
        secret: 'x',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create('org-1', 'u', {
        name: 'bad2',
        kind: 'csv',
        url: 'https://example.com/a.csv',
        authType: DataSourceAuthType.BEARER,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('clears the secret when updated with an empty string', async () => {
    const rows: DataSource[] = [];
    const service = new DataSourcesService(makeRepo(rows), makeCipher());
    const summary = await service.create('org-1', 'u', {
      name: 's',
      kind: 'json',
      url: 'https://example.com/a.json',
      authType: DataSourceAuthType.BEARER,
      secret: 'tok',
    });
    const updated = await service.update('org-1', summary.id, {
      authType: DataSourceAuthType.NONE,
      secret: '',
    });
    expect(updated.hasSecret).toBe(false);
    const resolved = await service.resolve('org-1', summary.id);
    expect(resolved.authHeader).toBeUndefined();
  });

  it('clears the stored secret when the URL host changes without a fresh secret (exfil guard)', async () => {
    const rows: DataSource[] = [];
    const service = new DataSourcesService(makeRepo(rows), makeCipher());
    const summary = await service.create('org-1', 'u', {
      name: 's',
      kind: 'json',
      url: 'https://trusted.example.com/data.json',
      authType: DataSourceAuthType.BEARER,
      secret: 'tok',
    });
    // EDITOR repoints the URL at an attacker host but keeps the write-only
    // secret (omits it) — the credential MUST NOT be carried over.
    const updated = await service.update('org-1', summary.id, {
      url: 'https://attacker.evil.com/data.json',
    });
    expect(updated.hasSecret).toBe(false);
    expect(updated.authType).toBe(DataSourceAuthType.NONE);
    // And resolve() no longer attaches the decrypted credential.
    const resolved = await service.resolve('org-1', summary.id);
    expect(resolved.authHeader).toBeUndefined();
    expect(resolved.config.url).toBe('https://attacker.evil.com/data.json');
  });

  it('keeps the secret when only the path/query changes on the same host', async () => {
    const rows: DataSource[] = [];
    const service = new DataSourcesService(makeRepo(rows), makeCipher());
    const summary = await service.create('org-1', 'u', {
      name: 's',
      kind: 'json',
      url: 'https://trusted.example.com/v1/data.json',
      authType: DataSourceAuthType.BEARER,
      secret: 'tok',
    });
    const updated = await service.update('org-1', summary.id, {
      url: 'https://trusted.example.com/v2/data.json?limit=5',
    });
    expect(updated.hasSecret).toBe(true);
    const resolved = await service.resolve('org-1', summary.id);
    expect(resolved.authHeader).toEqual({
      name: 'Authorization',
      value: 'Bearer tok',
    });
  });

  it('keeps a freshly-supplied secret even when the host changes', async () => {
    const rows: DataSource[] = [];
    const service = new DataSourcesService(makeRepo(rows), makeCipher());
    const summary = await service.create('org-1', 'u', {
      name: 's',
      kind: 'json',
      url: 'https://old.example.com/data.json',
      authType: DataSourceAuthType.BEARER,
      secret: 'old-tok',
    });
    const updated = await service.update('org-1', summary.id, {
      url: 'https://new.example.com/data.json',
      secret: 'new-tok',
    });
    expect(updated.hasSecret).toBe(true);
    const resolved = await service.resolve('org-1', summary.id);
    expect(resolved.authHeader).toEqual({
      name: 'Authorization',
      value: 'Bearer new-tok',
    });
  });

  it('404s a cross-org id', async () => {
    const rows: DataSource[] = [];
    const service = new DataSourcesService(makeRepo(rows), makeCipher());
    const summary = await service.create('org-1', 'u', {
      name: 's',
      kind: 'csv',
      url: 'https://example.com/a.csv',
    });
    await expect(service.resolve('org-2', summary.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
