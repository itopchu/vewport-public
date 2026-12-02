/**
 * Tests for `scripts/docker-gc.mjs` pure helpers.
 *
 * Run with:
 *   node --test scripts/__tests__/docker-gc.spec.mjs
 *
 * Uses node:test (no jest) to match the other scripts/ tests
 * (check-bundle-budget.spec.mjs, offsite-mirror.spec.mjs) — scripts/ is not in
 * any jest project, so @jest/globals would not resolve there.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveKeepStorageGb,
  buildPruneArgs,
  parseSizeToBytes,
  parseReclaimable,
  formatBytes,
} from '../docker-gc.mjs';

test('resolveKeepStorageGb: defaults to 10 for undefined/null/empty', () => {
  assert.equal(resolveKeepStorageGb(undefined), 10);
  assert.equal(resolveKeepStorageGb(null), 10);
  assert.equal(resolveKeepStorageGb(''), 10);
});

test('resolveKeepStorageGb: parses numeric strings and floors them', () => {
  assert.equal(resolveKeepStorageGb('20'), 20);
  assert.equal(resolveKeepStorageGb('15.9'), 15);
  assert.equal(resolveKeepStorageGb(25), 25);
});

test('resolveKeepStorageGb: falls back to 10 for non-numeric / non-positive', () => {
  assert.equal(resolveKeepStorageGb('abc'), 10);
  assert.equal(resolveKeepStorageGb('0'), 10);
  assert.equal(resolveKeepStorageGb('-5'), 10);
});

test('buildPruneArgs: builds builder prune args with a keep-storage window', () => {
  assert.deepEqual(buildPruneArgs(10), ['builder', 'prune', '-f', '--keep-storage', '10GB']);
  assert.deepEqual(buildPruneArgs(30), ['builder', 'prune', '-f', '--keep-storage', '30GB']);
});

test('buildPruneArgs: never includes -a/--all and always forces (-f)', () => {
  const args = buildPruneArgs(10);
  assert.ok(!args.includes('-a'));
  assert.ok(!args.includes('--all'));
  assert.ok(args.includes('-f'));
});

test('buildPruneArgs: normalises bad keep values to the 10GB default', () => {
  assert.deepEqual(buildPruneArgs('nope'), [
    'builder',
    'prune',
    '-f',
    '--keep-storage',
    '10GB',
  ]);
});

test('parseSizeToBytes: parses docker size strings', () => {
  assert.equal(parseSizeToBytes('0B'), 0);
  assert.equal(parseSizeToBytes('512.0MB'), 512_000_000);
  assert.equal(parseSizeToBytes('12.3GB'), 12_300_000_000);
  assert.equal(parseSizeToBytes('1KiB'), 1024);
});

test('parseSizeToBytes: ignores trailing percentage suffixes', () => {
  assert.equal(parseSizeToBytes('12.3GB (45%)'), 12_300_000_000);
});

test('parseSizeToBytes: returns 0 for garbage', () => {
  assert.equal(parseSizeToBytes(''), 0);
  assert.equal(parseSizeToBytes('N/A'), 0);
  assert.equal(parseSizeToBytes(null), 0);
});

test('parseReclaimable: sums the Reclaimable field across docker system df rows', () => {
  const stdout = [
    JSON.stringify({ Type: 'Images', Reclaimable: '2.0GB (50%)' }),
    JSON.stringify({ Type: 'Containers', Reclaimable: '0B' }),
    JSON.stringify({ Type: 'Local Volumes', Reclaimable: '0B (0%)' }),
    JSON.stringify({ Type: 'Build Cache', Reclaimable: '93.0GB' }),
  ].join('\n');
  assert.equal(parseReclaimable(stdout), 95_000_000_000);
});

test('parseReclaimable: skips malformed lines and tolerates empty input', () => {
  assert.equal(parseReclaimable(''), 0);
  assert.equal(parseReclaimable('not json\n{bad'), 0);
  const mixed = ['garbage', JSON.stringify({ Reclaimable: '1.0GB' })].join('\n');
  assert.equal(parseReclaimable(mixed), 1_000_000_000);
});

test('formatBytes: formats bytes in base-1000 units like docker', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(950), '950 B');
  assert.equal(formatBytes(1_500_000), '1.5 MB');
  assert.equal(formatBytes(93_000_000_000), '93 GB');
});

test('formatBytes: returns 0 B for non-finite / negative input', () => {
  assert.equal(formatBytes(-5), '0 B');
  assert.equal(formatBytes(NaN), '0 B');
});
