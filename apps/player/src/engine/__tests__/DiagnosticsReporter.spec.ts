import { beforeEach, describe, expect, it } from 'vitest';
import {
  ScreenDiagnosticKind,
  type ScreenDiagnosticReport,
} from '@vewport/shared-types';
import {
  DiagnosticsReporter,
  classifyFailure,
} from '../DiagnosticsReporter';
import {
  DIAGNOSTICS_SPOOL_CAP,
  readDiagnosticsSpool,
} from '../../utils/diagnostics-spool';

/**
 * A controllable clock + an in-memory poster. `flush()` lets the test
 * await the fire-and-forget `send()` microtask queue.
 */
function makeHarness(opts: { dedupeWindowMs?: number } = {}): {
  reporter: DiagnosticsReporter;
  posts: ScreenDiagnosticReport[];
  advance: (ms: number) => void;
  flush: () => Promise<void>;
} {
  const posts: ScreenDiagnosticReport[] = [];
  let clock = 1_000_000;
  const reporter = new DiagnosticsReporter({
    screenId: 'screen-1',
    now: () => clock,
    dedupeWindowMs: opts.dedupeWindowMs,
    postImpl: async (_screenId, report) => {
      posts.push(report);
    },
  });
  return {
    reporter,
    posts,
    advance: (ms: number) => {
      clock += ms;
    },
    // Two awaited ticks drain the Promise.resolve().then() chain in send().
    flush: async () => {
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

describe('classifyFailure', () => {
  it('maps each source to its kind', () => {
    expect(classifyFailure({ source: 'asset' })).toBe(
      ScreenDiagnosticKind.ASSET_DECODE,
    );
    expect(classifyFailure({ source: 'network' })).toBe(
      ScreenDiagnosticKind.NETWORK,
    );
    expect(classifyFailure({ source: 'renderer' })).toBe(
      ScreenDiagnosticKind.RENDERER,
    );
    expect(classifyFailure({ source: 'unknown' })).toBe(
      ScreenDiagnosticKind.UNKNOWN,
    );
  });

  it('detects OOM ahead of the source mapping', () => {
    expect(
      classifyFailure({
        source: 'renderer',
        message: 'Render failed: out of memory',
      }),
    ).toBe(ScreenDiagnosticKind.OOM);
    expect(
      classifyFailure({
        source: 'asset',
        error: new RangeError('Array buffer allocation failed'),
      }),
    ).toBe(ScreenDiagnosticKind.OOM);
  });
});

describe('DiagnosticsReporter', () => {
  it('reportError posts a classified error row', async () => {
    const h = makeHarness();
    h.reporter.reportError({
      source: 'asset',
      error: new Error('image load failed'),
    });
    await h.flush();

    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]?.kind).toBe(ScreenDiagnosticKind.ASSET_DECODE);
    expect(h.posts[0]?.message).toBe('image load failed');
    expect(h.posts[0]?.recovered).toBe(false);
    expect(h.reporter.hasActiveError).toBe(true);
  });

  it('dedupes identical kind+message inside the dedupe window', async () => {
    const h = makeHarness({ dedupeWindowMs: 60_000 });
    h.reporter.reportError({ source: 'network', message: 'socket dropped' });
    h.reporter.reportError({ source: 'network', message: 'socket dropped' });
    await h.flush();
    expect(h.posts).toHaveLength(1);

    // After the window elapses, the same failure posts again.
    h.advance(60_001);
    h.reporter.reportError({ source: 'network', message: 'socket dropped' });
    await h.flush();
    expect(h.posts).toHaveLength(2);
  });

  it('does not dedupe different messages', async () => {
    const h = makeHarness();
    h.reporter.reportError({ source: 'network', message: 'drop A' });
    h.reporter.reportError({ source: 'network', message: 'drop B' });
    await h.flush();
    expect(h.posts).toHaveLength(2);
  });

  it('reportRecovery posts a recovered row only after an error', async () => {
    const h = makeHarness();

    // No prior error -> recovery is a no-op.
    h.reporter.reportRecovery();
    await h.flush();
    expect(h.posts).toHaveLength(0);

    h.reporter.reportError({ source: 'renderer', message: 'render dropped' });
    await h.flush();
    h.reporter.reportRecovery('back to health');
    await h.flush();

    expect(h.posts).toHaveLength(2);
    expect(h.posts[1]?.recovered).toBe(true);
    expect(h.posts[1]?.message).toBe('back to health');
    expect(h.reporter.hasActiveError).toBe(false);
  });

  it('a fresh error after recovery posts again (dedupe cache cleared)', async () => {
    const h = makeHarness();
    h.reporter.reportError({ source: 'network', message: 'same drop' });
    await h.flush();
    h.reporter.reportRecovery();
    await h.flush();
    h.reporter.reportError({ source: 'network', message: 'same drop' });
    await h.flush();
    expect(h.posts).toHaveLength(3);
  });

  it('never throws when the POST rejects', async () => {
    const posts: ScreenDiagnosticReport[] = [];
    const reporter = new DiagnosticsReporter({
      screenId: 'screen-x',
      postImpl: async (_id, report) => {
        posts.push(report);
        throw new Error('endpoint down');
      },
    });
    // Must not throw synchronously.
    expect(() =>
      reporter.reportError({ source: 'asset', message: 'broken' }),
    ).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(posts).toHaveLength(1);
  });

  it('dispose() stops accepting reports', async () => {
    const h = makeHarness();
    h.reporter.dispose();
    h.reporter.reportError({ source: 'renderer', message: 'after dispose' });
    await h.flush();
    expect(h.posts).toHaveLength(0);
  });
});

/**
 * MODE 29 — diagnostics were DROPPED while offline.
 *
 * `send()` is fire-and-forget and a rejected POST was only `logger.warn`ed, so
 * every failure during an outage — exactly when failures cluster — was lost
 * forever. Reports now spool to localStorage (capped, oldest dropped) and are
 * flushed when the realtime channel reports it is back.
 */
describe('DiagnosticsReporter — offline spool (mode 29)', () => {
  /** A reporter whose POST outcome the test flips between attempts. */
  function makeFlakyHarness(): {
    reporter: DiagnosticsReporter;
    posts: ScreenDiagnosticReport[];
    setOnline: (ok: boolean) => void;
    flush: () => Promise<void>;
  } {
    const posts: ScreenDiagnosticReport[] = [];
    let online = false;
    const reporter = new DiagnosticsReporter({
      screenId: 'screen-offline',
      postImpl: async (_id, report) => {
        if (!online) throw new Error('Failed to fetch');
        posts.push(report);
      },
    });
    return {
      reporter,
      posts,
      setOnline: (ok: boolean) => {
        online = ok;
      },
      // The rejection path is longer than the success path (an async
      // postImpl's rejected promise is adopted by .then before .catch runs),
      // so drain generously.
      flush: async () => {
        for (let i = 0; i < 8; i += 1) await Promise.resolve();
      },
    };
  }

  beforeEach(() => {
    window.localStorage.clear();
  });

  it('spools a failed POST and re-sends it on flushSpool()', async () => {
    const h = makeFlakyHarness();

    h.reporter.reportError({ source: 'network', message: 'socket dropped' });
    await h.flush();
    expect(h.posts).toHaveLength(0);
    expect(readDiagnosticsSpool()).toHaveLength(1);

    // The link comes back; the engine flushes on (re)connect.
    h.setOnline(true);
    h.reporter.flushSpool();
    await h.flush();

    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]?.message).toBe('socket dropped');
    // The spool took ownership up front, so nothing can double-post.
    expect(readDiagnosticsSpool()).toHaveLength(0);
  });

  it('re-spools when the retry also fails (nothing is lost, no growth)', async () => {
    const h = makeFlakyHarness();
    h.reporter.reportError({ source: 'renderer', message: 'still down' });
    await h.flush();
    expect(readDiagnosticsSpool()).toHaveLength(1);

    // A flush attempted too early: the POST fails again and re-spools.
    h.reporter.flushSpool();
    await h.flush();
    expect(h.posts).toHaveLength(0);
    expect(readDiagnosticsSpool()).toHaveLength(1);
  });

  it('caps the spool, dropping the OLDEST entries', async () => {
    const h = makeFlakyHarness();
    // dedupe is per kind+message, so vary the message.
    for (let i = 0; i < DIAGNOSTICS_SPOOL_CAP + 5; i += 1) {
      h.reporter.reportError({ source: 'asset', message: 'broken #' + String(i) });
      await h.flush();
    }
    const spooled = readDiagnosticsSpool();
    expect(spooled).toHaveLength(DIAGNOSTICS_SPOOL_CAP);
    // Oldest dropped: #0..#4 are gone, the newest is the last one filed.
    expect(spooled[0]?.message).toBe('broken #5');
    expect(spooled[spooled.length - 1]?.message).toBe(
      'broken #' + String(DIAGNOSTICS_SPOOL_CAP + 4),
    );
  });

  it('flushSpool() is a no-op with an empty spool and after dispose', async () => {
    const h = makeFlakyHarness();
    h.setOnline(true);
    h.reporter.flushSpool();
    await h.flush();
    expect(h.posts).toHaveLength(0);

    // A spooled report is NOT flushed by a disposed reporter.
    h.setOnline(false);
    h.reporter.reportError({ source: 'network', message: 'late' });
    await h.flush();
    expect(readDiagnosticsSpool()).toHaveLength(1);
    h.reporter.dispose();
    h.setOnline(true);
    h.reporter.flushSpool();
    await h.flush();
    expect(h.posts).toHaveLength(0);
    expect(readDiagnosticsSpool()).toHaveLength(1);
  });
});
