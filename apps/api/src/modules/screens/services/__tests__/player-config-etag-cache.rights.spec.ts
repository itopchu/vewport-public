import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { SoftwareRightsSnapshot } from '@vewport/shared-types';
import { SoftwareRightsService } from '../../../../common/limits/software-rights.service';
import { CONFIG_ETAG_TTL_SECONDS, orgConfigEpochKey, PlayerConfigEtagCacheService, screenConfigEtagKey } from '../player-config-etag-cache.service';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '33333333-3333-4333-8333-333333333333';
const SCREEN = '22222222-2222-4222-8222-222222222222';
const active = (): SoftwareRightsSnapshot => ({ profile: 'self-deployed', status: 'active', coreVersion: '0.0.1',
  purchasedVersion: '0.0.1', commercialScreens: 'unlimited', operationalStorageMb: 100 });
const legacy = (): SoftwareRightsSnapshot => ({ profile: 'legacy', status: 'disabled', coreVersion: '0.0.1',
  purchasedVersion: null, commercialScreens: 'legacy', operationalStorageMb: null });

class OwnedRedis extends EventEmitter {
  status = 'ready';
  readonly values: Map<string, string>;
  constructor(values: Map<string, string>) { super(); this.values = values; }
  mget = jest.fn(async (...keys: string[]): Promise<Array<string | null>> => keys.map(key => this.values.get(key) ?? null));
  set = jest.fn(async (key: string, value: string, _mode: string, _ttl: number): Promise<string> => { this.values.set(key, value); return 'OK'; });
  disconnect = jest.fn(() => { this.status = 'end'; this.emit('end'); });
}
const live: PlayerConfigEtagCacheService[] = [];
function fixture(snapshot?: SoftwareRightsSnapshot, values = new Map<string, string>()) {
  const owned = new OwnedRedis(values);
  const parent = Object.assign(new EventEmitter(), { status: 'ready', duplicate: jest.fn((_options: unknown) => owned), disconnect: jest.fn() });
  const getSnapshot = jest.fn(() => snapshot);
  const rights = snapshot ? { getSnapshot } as unknown as SoftwareRightsService : undefined;
  const service = new PlayerConfigEtagCacheService(parent as unknown as Redis, rights); live.push(service);
  return { service, values, owned, parent, getSnapshot };
}
function oldEntry(values: Map<string, string>, patch: Record<string, unknown> = {}): void {
  values.set(screenConfigEtagKey(SCREEN), JSON.stringify({ etag: 'W/"legacy"', epoch: 0, version: 1, storedAtMs: Date.now(), ...patch }));
}
afterEach(() => { for (const service of live.splice(0)) service.onApplicationShutdown(); });

describe('player conditional cache is bound to immutable startup software rights', () => {
  it.each([undefined, legacy()])('preserves old versioned legacy entries and store shape for legacy context %p', snapshot => {
    const f = fixture(snapshot); oldEntry(f.values);
    return (async () => {
      expect(await f.service.read(ORG, SCREEN)).toEqual({ entry: { etag: 'W/"legacy"', epoch: 0 }, epoch: 0 });
      await f.service.store(SCREEN, 'W/"current"', 0);
      const raw = f.values.get(screenConfigEtagKey(SCREEN)); assertDefined(raw);
      expect(JSON.parse(raw)).toEqual({ etag: 'W/"current"', epoch: 0, version: 1, storedAtMs: expect.any(Number) });
      expect(f.owned.set).toHaveBeenCalledWith(screenConfigEtagKey(SCREEN), raw, 'EX', CONFIG_ETAG_TTL_SECONDS);
    })();
  });

  it('cannot serve a legacy cached ETag after self-deployed activation', async () => {
    const f = fixture(active()); oldEntry(f.values);
    expect(await f.service.read(ORG, SCREEN)).toEqual({ entry: null, epoch: 0 });
  });

  it('cannot reuse an active/unlocked cached ETag after returning to the legacy profile', async () => {
    const f = fixture(active()); await f.service.store(SCREEN, 'W/"active"', 0);
    const reverted = fixture(legacy(), f.values);
    expect(await reverted.service.read(ORG, SCREEN)).toEqual({ entry: null, epoch: 0 });
    expect(await fixture(undefined, f.values).service.read(ORG, SCREEN)).toEqual({ entry: null, epoch: 0 });
  });

  it('stores only a bounded deterministic public-snapshot SHA256 and hits for the same startup identity', async () => {
    const snapshot = active(), f = fixture(snapshot); await f.service.store(SCREEN, 'W/"active"', 0);
    const raw = f.values.get(screenConfigEtagKey(SCREEN)); assertDefined(raw);
    const stored: Record<string, unknown> = JSON.parse(raw);
    const expected = createHash('sha256').update(JSON.stringify({ profile: snapshot.profile, status: snapshot.status, coreVersion: snapshot.coreVersion,
      purchasedVersion: snapshot.purchasedVersion, commercialScreens: snapshot.commercialScreens, operationalStorageMb: snapshot.operationalStorageMb })).digest('hex');
    expect(stored.rightsIdentity).toBe(expected); expect(String(stored.rightsIdentity)).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(stored).sort()).toEqual(['epoch', 'etag', 'rightsIdentity', 'storedAtMs', 'version']);
    const reordered = { operationalStorageMb: 100, commercialScreens: 'unlimited' as const, purchasedVersion: '0.0.1', coreVersion: '0.0.1', status: 'active' as const, profile: 'self-deployed' as const };
    const same = fixture(reordered, f.values);
    expect(await same.service.read(ORG, SCREEN)).toEqual({ entry: { etag: 'W/"active"', epoch: 0, rightsIdentity: expected }, epoch: 0 });
  });

  it.each([
    { status: 'missing-proof' as const, purchasedVersion: null, commercialScreens: 'legacy' as const, operationalStorageMb: null },
    { status: 'version-mismatch' as const, purchasedVersion: '0.0.2', commercialScreens: 'legacy' as const, operationalStorageMb: null },
    { coreVersion: '0.0.2' }, { purchasedVersion: '0.0.2' }, { operationalStorageMb: 200 },
    { commercialScreens: 'legacy' as const },
  ])('misses an existing entry when a startup rights field changes: %p', async patch => {
    const f = fixture(active()); await f.service.store(SCREEN, 'W/"old"', 0);
    expect(await fixture({ ...active(), ...patch }, f.values).service.read(ORG, SCREEN)).toEqual({ entry: null, epoch: 0 });
  });

  it('also misses when inactive rights become active after restart', async () => {
    const f = fixture({ ...active(), status: 'unverifiable-proof', commercialScreens: 'legacy', operationalStorageMb: null });
    await f.service.store(SCREEN, 'W/"locked"', 0);
    expect(await fixture(active(), f.values).service.read(ORG, SCREEN)).toEqual({ entry: null, epoch: 0 });
  });

  it.each(['', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 1, false, [], {}])('rejects malformed rights identity %p in either profile', async identity => {
    const values = new Map<string, string>(); oldEntry(values, { rightsIdentity: identity });
    expect(await fixture(legacy(), values).service.read(ORG, SCREEN)).toEqual({ entry: null, epoch: 0 });
    expect(await fixture(active(), values).service.read(ORG, SCREEN)).toEqual({ entry: null, epoch: 0 });
  });

  it('normalizes explicit null identity only as legacy', async () => {
    const values = new Map<string, string>(); oldEntry(values, { rightsIdentity: null });
    expect((await fixture(legacy(), values).service.read(ORG, SCREEN)).entry).not.toBeNull();
    expect((await fixture(active(), values).service.read(ORG, SCREEN)).entry).toBeNull();
  });

  it('retains exact requested screen/org keys and exposes epoch changes for the controller fence', async () => {
    const f = fixture(active()); f.values.set(orgConfigEpochKey(ORG), '4'); f.values.set(orgConfigEpochKey(OTHER_ORG), '9');
    await f.service.store(SCREEN, 'W/"epoch-four"', 4);
    const own = await f.service.read(ORG, SCREEN); expect(own.epoch).toBe(4); expect(own.entry?.epoch).toBe(4);
    const other = await f.service.read(OTHER_ORG, SCREEN); expect(other.epoch).toBe(9); expect(other.entry?.epoch).toBe(4);
    expect(f.owned.mget).toHaveBeenLastCalledWith(screenConfigEtagKey(SCREEN), orgConfigEpochKey(OTHER_ORG));
    f.values.set(orgConfigEpochKey(ORG), 'corrupt'); expect(await f.service.read(ORG, SCREEN)).toEqual({ entry: null, epoch: null });
    expect(f.parent.disconnect).not.toHaveBeenCalled();
  });

  it('still refuses expired entries and entries written after shutdown', async () => {
    const f = fixture(active()); await f.service.store(SCREEN, 'W/"active"', 0);
    const raw = f.values.get(screenConfigEtagKey(SCREEN)); assertDefined(raw);
    const stored: Record<string, unknown> = JSON.parse(raw); stored.storedAtMs = Date.now() - CONFIG_ETAG_TTL_SECONDS * 1000;
    f.values.set(screenConfigEtagKey(SCREEN), JSON.stringify(stored)); expect((await f.service.read(ORG, SCREEN)).entry).toBeNull();
    f.service.onApplicationShutdown(); const before = f.owned.set.mock.calls.length;
    await f.service.store(SCREEN, 'W/"late"', 0); expect(f.owned.set.mock.calls.length).toBe(before);
    expect(f.owned.disconnect).toHaveBeenCalledTimes(1);
  });

  it('captures rights once at startup instead of hot-switching under an in-flight resolution', async () => {
    const snapshot = active(), f = fixture(snapshot); snapshot.operationalStorageMb = 500;
    await f.service.store(SCREEN, 'W/"startup"', 0); expect(f.getSnapshot).toHaveBeenCalledTimes(1);
    const sameStartup = fixture(active(), f.values); expect((await sameStartup.service.read(ORG, SCREEN)).entry).not.toBeNull();
  });
});

function assertDefined(value: string | undefined): asserts value is string {
  if (value === undefined) throw new Error('Owned cache fixture entry missing');
}
