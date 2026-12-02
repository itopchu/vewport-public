import 'reflect-metadata';
import type { Redis } from 'ioredis';
import type { PlayerPlayheadSample } from '@vewport/shared-types';
import {
  ScreenPresenceService,
  parsePlayheadSample,
  toNowPlayingEventPlayhead,
  type ScreenPresenceBeat,
} from '../screen-presence.service';
import { orgPresenceKey } from '../screen-room.util';

/**
 * Phase 3.3 remainder — the presence hash as the authoritative FRESH store.
 *
 * Contract under test:
 *   - `recordBeat` lands lastSeenAt + status + the NARROWED playhead in the
 *     org hash on every beat, increments the beat counter, and NEVER throws
 *     (Redis failures degrade to `persisted:false` / `previous:null` so the
 *     heartbeat ack survives and callers fail open on DB decimation).
 *   - `itemChanged` follows the `screen:now-playing` WS contract: differs
 *     from the previous presence itemId; a first beat counts as changed
 *     exactly when an itemId is present.
 *   - Legacy bare-ISO-string hash values (pre-remainder markOnline) parse as
 *     "no record" — rollout without migration.
 *   - `readBeat` returns the typed record, null for absent/legacy values,
 *     and THROWS on a Redis error so the now-playing resolver can
 *     distinguish "authoritative absence" from "store unavailable".
 */
describe('ScreenPresenceService — presence beats (Phase 3.3 remainder)', () => {
  const ORG = 'org-1';
  const SCREEN = 'screen-1';
  const NOW = new Date('2026-07-21T12:00:00.000Z');

  interface FakeHashRedis {
    redis: Redis;
    hashes: Map<string, Map<string, string>>;
    failNext: (command: 'hget' | 'hset') => void;
  }

  /** Minimal in-memory hash-only ioredis stand-in (hget/hset/hdel/hkeys/hlen). */
  function makeFakeHashRedis(): FakeHashRedis {
    const hashes = new Map<string, Map<string, string>>();
    const failing = new Set<string>();
    function guard(command: string): void {
      if (failing.delete(command)) {
        throw new Error('simulated Redis failure: ' + command);
      }
    }
    const fake = {
      async hget(key: string, field: string): Promise<string | null> {
        guard('hget');
        return hashes.get(key)?.get(field) ?? null;
      },
      async hset(key: string, field: string, value: string): Promise<number> {
        guard('hset');
        let hash = hashes.get(key);
        if (!hash) {
          hash = new Map<string, string>();
          hashes.set(key, hash);
        }
        const isNew = !hash.has(field);
        hash.set(field, value);
        return isNew ? 1 : 0;
      },
      async hdel(key: string, field: string): Promise<number> {
        return hashes.get(key)?.delete(field) ? 1 : 0;
      },
      async hkeys(key: string): Promise<string[]> {
        return Array.from(hashes.get(key)?.keys() ?? []);
      },
      async hlen(key: string): Promise<number> {
        return hashes.get(key)?.size ?? 0;
      },
    };
    return {
      redis: fake as unknown as Redis,
      hashes,
      failNext: (command) => {
        failing.add(command);
      },
    };
  }

  function sample(
    overrides: Partial<PlayerPlayheadSample> = {},
  ): PlayerPlayheadSample {
    return {
      itemId: 'item-1',
      index: 0,
      elapsedMs: 12_000,
      lastAdvanceAtMs: 1_700_000_000_000,
      ...overrides,
    };
  }

  function storedBeat(rig: FakeHashRedis): ScreenPresenceBeat {
    const raw = rig.hashes.get(orgPresenceKey(ORG))?.get(SCREEN);
    if (raw === undefined) {
      throw new Error('no presence record stored for ' + SCREEN);
    }
    return JSON.parse(raw) as ScreenPresenceBeat;
  }

  it('first beat: lands the narrowed record, beats=1, itemChanged true when an itemId is present', async () => {
    const rig = makeFakeHashRedis();
    const svc = new ScreenPresenceService(rig.redis);

    const beat = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: sample(),
    });

    expect(beat.persisted).toBe(true);
    expect(beat.previous).toBeNull();
    expect(beat.itemChanged).toBe(true);
    expect(beat.current).toEqual({
      lastSeenAt: NOW.toISOString(),
      status: 'online',
      beats: 1,
      playhead: sample(),
    });
    expect(storedBeat(rig)).toEqual(beat.current);
  });

  it('first beat with a null playhead (tombstone): itemChanged false', async () => {
    const rig = makeFakeHashRedis();
    const svc = new ScreenPresenceService(rig.redis);

    const beat = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: null,
    });

    expect(beat.itemChanged).toBe(false);
    expect(beat.current.playhead).toBeNull();
  });

  it('steady state: same itemId keeps itemChanged false and increments beats', async () => {
    const rig = makeFakeHashRedis();
    const svc = new ScreenPresenceService(rig.redis);

    await svc.recordBeat(ORG, SCREEN, { at: NOW, status: 'online', playhead: sample() });
    const second = await svc.recordBeat(ORG, SCREEN, {
      at: new Date(NOW.getTime() + 30_000),
      status: 'online',
      playhead: sample({ elapsedMs: 42_000 }),
    });

    expect(second.itemChanged).toBe(false);
    expect(second.current.beats).toBe(2);
    expect(second.previous?.beats).toBe(1);
  });

  it('flips itemChanged on an item advance, on non-null→null, and on null→non-null', async () => {
    const rig = makeFakeHashRedis();
    const svc = new ScreenPresenceService(rig.redis);

    await svc.recordBeat(ORG, SCREEN, { at: NOW, status: 'online', playhead: sample() });
    const advanced = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: sample({ itemId: 'item-2', index: 1, elapsedMs: 0 }),
    });
    expect(advanced.itemChanged).toBe(true);

    const toNull = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: null,
    });
    expect(toNull.itemChanged).toBe(true);

    const backToItem = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: sample({ itemId: 'item-2' }),
    });
    expect(backToItem.itemChanged).toBe(true);
  });

  it('narrows junk playhead values to null before storing (never persists garbage)', async () => {
    const rig = makeFakeHashRedis();
    const svc = new ScreenPresenceService(rig.redis);

    const beat = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: { itemId: 5, index: 'x', elapsedMs: 'y' },
    });

    expect(beat.current.playhead).toBeNull();
    expect(storedBeat(rig).playhead).toBeNull();
  });

  it('treats a legacy bare-ISO-string hash value as "no record" (first-beat rules apply)', async () => {
    const rig = makeFakeHashRedis();
    await rig.redis.hset(orgPresenceKey(ORG), SCREEN, NOW.toISOString());
    const svc = new ScreenPresenceService(rig.redis);

    const beat = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: sample(),
    });

    expect(beat.previous).toBeNull();
    expect(beat.itemChanged).toBe(true);
    expect(beat.current.beats).toBe(1);
  });

  it('markOnline seeds a beats=0 / null-playhead record so the first beat is a K-write beat', async () => {
    const rig = makeFakeHashRedis();
    const svc = new ScreenPresenceService(rig.redis);

    await svc.markOnline(ORG, SCREEN);
    expect(storedBeat(rig)).toEqual({
      lastSeenAt: expect.any(String),
      status: 'online',
      beats: 0,
      playhead: null,
    });

    const beat = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: sample(),
    });
    expect(beat.current.beats).toBe(1);
    // Seeded previous record (playhead null) + a real itemId → changed.
    expect(beat.itemChanged).toBe(true);
  });

  it('NEVER throws from recordBeat: hget failure degrades previous to null; hset failure flips persisted false', async () => {
    const rig = makeFakeHashRedis();
    const svc = new ScreenPresenceService(rig.redis);
    await svc.recordBeat(ORG, SCREEN, { at: NOW, status: 'online', playhead: sample() });

    rig.failNext('hget');
    const blindRead = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: sample(),
    });
    expect(blindRead.previous).toBeNull();
    // First-beat rule on an unreadable previous — over-reports, never suppresses.
    expect(blindRead.itemChanged).toBe(true);
    expect(blindRead.persisted).toBe(true);

    rig.failNext('hset');
    const blindWrite = await svc.recordBeat(ORG, SCREEN, {
      at: NOW,
      status: 'online',
      playhead: sample(),
    });
    expect(blindWrite.persisted).toBe(false);
  });

  it('readBeat returns the typed record, null when absent/legacy, and throws on a Redis error', async () => {
    const rig = makeFakeHashRedis();
    const svc = new ScreenPresenceService(rig.redis);

    await expect(svc.readBeat(ORG, SCREEN)).resolves.toBeNull();

    await svc.recordBeat(ORG, SCREEN, { at: NOW, status: 'online', playhead: sample() });
    await expect(svc.readBeat(ORG, SCREEN)).resolves.toEqual({
      lastSeenAt: NOW.toISOString(),
      status: 'online',
      beats: 1,
      playhead: sample(),
    });

    rig.failNext('hget');
    await expect(svc.readBeat(ORG, SCREEN)).rejects.toThrow(
      'simulated Redis failure: hget',
    );
  });

  describe('helpers', () => {
    it('parsePlayheadSample mirrors the wire-shape narrowing (junk/tombstone → null)', () => {
      expect(parsePlayheadSample(sample())).toEqual(sample());
      expect(parsePlayheadSample(null)).toBeNull();
      expect(parsePlayheadSample(undefined)).toBeNull();
      expect(parsePlayheadSample('junk')).toBeNull();
      expect(parsePlayheadSample({ itemId: 5 })).toBeNull();
      expect(
        parsePlayheadSample(sample({ elapsedMs: Number.NaN })),
      ).toBeNull();
    });

    it('toNowPlayingEventPlayhead maps elapsedMs to whole seconds and requires an itemId', () => {
      expect(toNowPlayingEventPlayhead(sample({ elapsedMs: 43_400 }))).toEqual({
        itemId: 'item-1',
        positionSeconds: 43,
        durationSeconds: null,
      });
      expect(toNowPlayingEventPlayhead(null)).toBeNull();
      expect(toNowPlayingEventPlayhead(sample({ itemId: null }))).toBeNull();
    });
  });
});
