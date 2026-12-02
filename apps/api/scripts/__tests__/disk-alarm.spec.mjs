/**
 * Tests for `scripts/disk-alarm.mjs` — the pure evaluation + parsing helpers.
 *
 * Run with:
 *   node --test scripts/__tests__/disk-alarm.spec.mjs
 *
 * Mirrors the import + runner conventions of check-bundle-budget.spec.mjs:
 * `node:test` + `node:assert/strict`. The IO/gathering code is not exercised
 * here (it shells out to df/docker/S3); the unit-testable core is the pure
 * `evaluate` function plus the size parsers.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluate,
  parseDockerSize,
  parseDfOutput,
  sumDockerReclaimable,
  formatBytes,
} from '../disk-alarm.mjs';

const GB = 1024 ** 3;

/** Default thresholds matching the script's env defaults. */
const T = {
  warnPct: 70,
  critPct: 85,
  dockerReclaimableWarnGb: 20,
  storageWarnGb: undefined,
  backupWarnGb: 20,
};

// --- host filesystem % boundaries -----------------------------------------

test('evaluate: 69% host FS is ok', () => {
  const r = evaluate({ filesystem: { mount: '/', usePct: 69 } }, T);
  assert.equal(r.level, 'ok');
  assert.equal(r.breaches.length, 0);
});

test('evaluate: 70% host FS warns (inclusive boundary)', () => {
  const r = evaluate({ filesystem: { mount: '/', usePct: 70 } }, T);
  assert.equal(r.level, 'warn');
  assert.equal(r.breaches.length, 1);
});

test('evaluate: 84% host FS warns', () => {
  const r = evaluate({ filesystem: { mount: '/', usePct: 84 } }, T);
  assert.equal(r.level, 'warn');
});

test('evaluate: 85% host FS is crit (inclusive boundary)', () => {
  const r = evaluate({ filesystem: { mount: '/', usePct: 85 } }, T);
  assert.equal(r.level, 'crit');
  assert.equal(r.breaches.length, 1);
});

test('evaluate: 86% host FS is crit', () => {
  const r = evaluate({ filesystem: { mount: '/', usePct: 86 } }, T);
  assert.equal(r.level, 'crit');
});

// --- docker reclaimable boundaries ----------------------------------------

test('evaluate: docker reclaimable under threshold is ok', () => {
  const r = evaluate({ dockerReclaimableBytes: 19 * GB }, T);
  assert.equal(r.level, 'ok');
  assert.equal(r.breaches.length, 0);
});

test('evaluate: docker reclaimable at threshold warns (inclusive)', () => {
  const r = evaluate({ dockerReclaimableBytes: 20 * GB }, T);
  assert.equal(r.level, 'warn');
  assert.equal(r.breaches.length, 1);
});

test('evaluate: docker reclaimable over threshold warns', () => {
  const r = evaluate({ dockerReclaimableBytes: 115 * GB }, T);
  assert.equal(r.level, 'warn');
});

// --- object storage threshold is opt-in -----------------------------------

test('evaluate: storage over default (no threshold set) does NOT warn', () => {
  const r = evaluate({ storageBytes: 500 * GB }, T);
  assert.equal(r.level, 'ok');
});

test('evaluate: storage under explicit threshold is ok', () => {
  const r = evaluate({ storageBytes: 9 * GB }, { ...T, storageWarnGb: 10 });
  assert.equal(r.level, 'ok');
});

test('evaluate: storage at explicit threshold warns (inclusive)', () => {
  const r = evaluate({ storageBytes: 10 * GB }, { ...T, storageWarnGb: 10 });
  assert.equal(r.level, 'warn');
  assert.equal(r.breaches.length, 1);
});

// --- backup dir threshold -------------------------------------------------

test('evaluate: backup dir under threshold is ok', () => {
  const r = evaluate({ backupBytes: 19 * GB }, T);
  assert.equal(r.level, 'ok');
});

test('evaluate: backup dir at threshold warns (inclusive)', () => {
  const r = evaluate({ backupBytes: 20 * GB }, T);
  assert.equal(r.level, 'warn');
});

// --- precedence + aggregation ---------------------------------------------

test('evaluate: crit FS wins over a warn docker signal', () => {
  const r = evaluate(
    { filesystem: { mount: '/', usePct: 90 }, dockerReclaimableBytes: 30 * GB },
    T,
  );
  assert.equal(r.level, 'crit');
  assert.equal(r.breaches.length, 2);
});

test('evaluate: multiple warns stay warn and accumulate breaches', () => {
  const r = evaluate(
    {
      filesystem: { mount: '/', usePct: 72 },
      dockerReclaimableBytes: 25 * GB,
      backupBytes: 25 * GB,
    },
    T,
  );
  assert.equal(r.level, 'warn');
  assert.equal(r.breaches.length, 3);
});

test('evaluate: empty metrics is ok with no breaches', () => {
  const r = evaluate({}, T);
  assert.equal(r.level, 'ok');
  assert.equal(r.breaches.length, 0);
});

test('evaluate: null/NaN signals are ignored, not crashed on', () => {
  const r = evaluate(
    {
      filesystem: null,
      dockerReclaimableBytes: null,
      storageBytes: null,
      backupBytes: Number.NaN,
    },
    { ...T, storageWarnGb: 10 },
  );
  assert.equal(r.level, 'ok');
  assert.equal(r.breaches.length, 0);
});

// --- docker size parsing --------------------------------------------------

test('parseDockerSize parses docker human sizes', () => {
  assert.equal(parseDockerSize('0B'), 0);
  assert.equal(parseDockerSize('872.6MB'), Math.round(872.6 * 1024 ** 2));
  assert.equal(parseDockerSize('93.29GB'), Math.round(93.29 * 1024 ** 3));
  assert.equal(parseDockerSize('1.5kB'), Math.round(1.5 * 1024));
});

test('parseDockerSize is robust to garbage and N/A', () => {
  assert.equal(parseDockerSize('N/A'), 0);
  assert.equal(parseDockerSize(''), 0);
  assert.equal(parseDockerSize('nonsense'), 0);
  assert.equal(parseDockerSize('0'), 0);
});

test('sumDockerReclaimable sums Reclaimable across json lines', () => {
  const stdout = [
    '{"Type":"Images","Reclaimable":"2GB (50%)"}',
    '{"Type":"Containers","Reclaimable":"0B"}',
    '{"Type":"Local Volumes","Reclaimable":"512MB"}',
    '{"Type":"Build Cache","Reclaimable":"93.29GB (78%)"}',
  ].join('\n');
  const expected = 2 * 1024 ** 3 + 0 + 512 * 1024 ** 2 + Math.round(93.29 * 1024 ** 3);
  assert.equal(sumDockerReclaimable(stdout), expected);
});

test('sumDockerReclaimable skips unparseable lines without aborting', () => {
  const stdout = ['not json', '{"Reclaimable":"1GB"}', '', '{"no":"field"}'].join('\n');
  assert.equal(sumDockerReclaimable(stdout), 1024 ** 3);
});

// --- df parsing -----------------------------------------------------------

test('parseDfOutput parses POSIX df -P -k output', () => {
  const stdout = [
    'Filesystem     1024-blocks      Used Available Capacity Mounted on',
    '/dev/sda1        103080888  72156620  30924268      71% /',
  ].join('\n');
  const r = parseDfOutput(stdout);
  assert.ok(r);
  assert.equal(r.mount, '/');
  assert.equal(r.usePct, 71);
  assert.equal(r.totalBytes, 103080888 * 1024);
  assert.equal(r.usedBytes, 72156620 * 1024);
});

test('parseDfOutput returns null on malformed input', () => {
  assert.equal(parseDfOutput('only a header line'), null);
});

test('formatBytes is human readable', () => {
  assert.equal(formatBytes(0), '0.00 B');
  assert.equal(formatBytes(1024), '1.00 KB');
  assert.equal(formatBytes(5 * 1024 ** 3), '5.00 GB');
});
