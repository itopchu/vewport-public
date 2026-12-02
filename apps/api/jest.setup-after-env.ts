/**
 * Global per-test cleanup, run after EVERY test in EVERY spec file.
 *
 * Guarantees no test leaves jest FAKE TIMERS installed for the next test — or,
 * in a shared CI jest worker, the next spec FILE. A leaked frozen `Date`
 * diverges time-bearing payloads: e.g. two `new Date()` calls in the
 * webhook-delivery row factory drift apart, so the rebuilt body no longer
 * hashes to the stored `payloadHash`. That class of failure only surfaces under
 * CI's parallel worker grouping — it passes in isolation and in a single-machine
 * full run — which is why it eluded local reproduction.
 *
 * `jest.useRealTimers()` is a no-op when real timers are already active, so this
 * is safe for every test. All fake-timer specs install timers in `beforeEach`
 * or inside an `it` (never `beforeAll`), so resetting after each test never
 * breaks a spec that relies on fake timers persisting across its cases.
 */
afterEach(() => {
  jest.useRealTimers();
});
