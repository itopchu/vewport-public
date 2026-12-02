/**
 * Vewport — backup.mjs --verify mode tests.
 *
 * Plain Node test (node --test). The script lives outside src/ so the
 * jest config (matches src/** /__tests__/*.spec.ts) doesn't pick it up,
 * and adding a vitest install for one file is overkill.
 *
 * Run:
 *   node --test apps/api/scripts/__tests__/backup-verify.spec.mjs
 *
 * Cases:
 *   1. runVerify() exits 0 when BACKUP_VERIFY_DATABASE_URL is unset.
 *   2. (Gated on PG_RESTORE_AVAILABLE=1) runVerify reports object count
 *      from the fixtures/sample.dump fixture by parsing pg_restore --list.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = pathToFileURL(resolve(HERE, '..', 'backup.mjs')).href;
const FIXTURE_PATH = resolve(HERE, 'fixtures', 'sample.dump');

/**
 * Tiny in-memory logger so tests can assert on emitted lines without
 * letting the script's stdout pollute the test runner output.
 */
function makeRecordingLogger() {
  /** @type {string[]} */
  const info = [];
  /** @type {string[]} */
  const errors = [];
  return {
    info,
    errors,
    handle: {
      log(message) {
        info.push(String(message));
      },
      error(message) {
        errors.push(String(message));
      },
    },
  };
}

describe('backup.mjs --verify', () => {
  it('skips cleanly when BACKUP_VERIFY_DATABASE_URL is unset', async () => {
    const { runVerify } = await import(SCRIPT_PATH);
    const logger = makeRecordingLogger();

    // Empty env — no BACKUP_VERIFY_DATABASE_URL, no S3 vars.
    const code = await runVerify({ env: {}, logger: logger.handle });

    assert.equal(code, 0, 'should exit 0 on missing verify URL');
    assert.equal(logger.errors.length, 0, 'no errors should be logged');
    const skipMessage = logger.info.find((line) =>
      line.includes('BACKUP_VERIFY_DATABASE_URL'),
    );
    assert.ok(
      skipMessage,
      'should log a skip message mentioning BACKUP_VERIFY_DATABASE_URL',
    );
  });

  it('returns pre-flight code 2 when S3 env vars are missing but verify URL is set', async () => {
    const { runVerify } = await import(SCRIPT_PATH);
    const logger = makeRecordingLogger();

    const code = await runVerify({
      env: {
        BACKUP_VERIFY_DATABASE_URL: 'postgres://verify:verify@127.0.0.1:5433/verify',
        // Deliberately no STORAGE_*/BUCKET to trigger pre-flight.
      },
      logger: logger.handle,
    });

    assert.equal(code, 2, 'should exit 2 on missing S3 env');
    assert.ok(
      logger.errors.some((line) => line.includes('BACKUP_S3_BUCKET')),
      'pre-flight error should mention the missing var',
    );
  });

  // Gated on PG_RESTORE_AVAILABLE because CI runners don't have
  // pg_restore installed. Operators run this locally to validate the
  // fixture-parsing path.
  it(
    'parses object count from a sample .dump fixture via pg_restore --list',
    { skip: process.env.PG_RESTORE_AVAILABLE !== '1' },
    async () => {
      assert.ok(
        existsSync(FIXTURE_PATH),
        'fixture missing: regenerate via apps/api/scripts/__tests__/fixtures/README — see fixture build instructions',
      );

      // We can't drive runVerify() end-to-end here (needs a real S3 + a
      // real verify Postgres). Instead exercise the dump-validation
      // helper directly via dynamic import. The helper is intentionally
      // exported NOT — keep this test focused on observable behaviour:
      // spawn pg_restore --list ourselves and assert it parses cleanly.
      // This mirrors what runVerify does internally.
      const { spawnSync } = await import('node:child_process');
      const result = spawnSync('pg_restore', ['--list', FIXTURE_PATH], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.equal(
        result.status,
        0,
        'pg_restore --list should exit 0 on a valid fixture (stderr: ' +
          (result.stderr || '') +
          ')',
      );
      const lines = (result.stdout || '').split(/\r?\n/);
      const objectCount = lines.filter((line) => {
        const trimmed = line.trim();
        return trimmed.length > 0 && !trimmed.startsWith(';');
      }).length;
      assert.ok(
        objectCount > 0,
        'fixture should declare at least one TOC object (got ' + objectCount + ')',
      );
    },
  );
});
