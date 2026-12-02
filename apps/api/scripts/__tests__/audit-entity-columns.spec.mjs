/**
 * Vewport — audit-entity-columns.mjs tests.
 *
 * Plain Node test (node --test). The script lives outside src/ so the
 * jest config (matches `src/**\/__tests__/*.spec.ts`) does not pick it up.
 *
 * Run:
 *   node --test apps/api/scripts/__tests__/audit-entity-columns.spec.mjs
 *
 * Cases:
 *   1. Clean fixture passes — a tmpdir containing one well-typed entity
 *      file is scanned via the script in a child process; exit 0.
 *   2. Bad fixture fails — a tmpdir containing one
 *      `@Column({ nullable: true })` without `type:` is detected; exit 1
 *      and stderr contains the file path, the offending line number,
 *      and the offender count summary.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { findOffenders } from '../audit-entity-columns.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, '..', 'audit-entity-columns.mjs');

const CLEAN_FIXTURE = `import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('clean')
export class CleanEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  optionalLabel!: string | null;

  @Column({ type: 'int', nullable: true })
  optionalCount!: number | null;

  @Column({ length: 200 })
  required!: string;
}
`;

const DIRTY_FIXTURE = `import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('dirty')
export class DirtyEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ length: 64, nullable: true })
  brokenLabel!: string | null;
}
`;

/**
 * Spawn the script with `ENTITIES_SCAN_ROOT` pointing at a temp dir.
 *
 * @param {string} root
 * @returns {{ status: number | null, stdout: string, stderr: string }}
 */
function runScript(root) {
  const result = spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, ENTITIES_SCAN_ROOT: root },
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

/**
 * @param {string} fixture
 * @returns {string} absolute path to the temp scan-root directory.
 */
function makeFixtureDir(fixture) {
  const root = mkdtempSync(join(tmpdir(), 'sc-audit-'));
  const sub = join(root, 'modules', 'sample', 'entities');
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, 'sample.entity.ts'), fixture, 'utf8');
  return root;
}

describe('audit-entity-columns.mjs', () => {
  it('exits 0 when every nullable @Column has an explicit type:', () => {
    const root = makeFixtureDir(CLEAN_FIXTURE);
    try {
      const { status, stdout, stderr } = runScript(root);
      assert.equal(status, 0, 'expected exit 0; stderr=' + stderr);
      assert.match(stdout, /entity file\(s\) scanned/);
      assert.equal(stderr, '');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('exits 1 and reports file:line + offender count when a column is missing type:', () => {
    const root = makeFixtureDir(DIRTY_FIXTURE);
    try {
      const { status, stderr } = runScript(root);
      assert.equal(status, 1, 'expected exit 1');
      // Fixture has the offending decorator on line 8.
      assert.match(stderr, /sample\.entity\.ts:8:\d+: @Column/);
      assert.match(stderr, /missing explicit type:/);
      assert.match(stderr, /1 offender\(s\) found/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('findOffenders pure function detects the bug shape directly', () => {
    const offenders = findOffenders(DIRTY_FIXTURE, '/virtual/dirty.entity.ts');
    assert.equal(offenders.length, 1);
    assert.equal(offenders[0].line, 8);
    assert.match(offenders[0].snippet, /nullable: true/);
    const clean = findOffenders(CLEAN_FIXTURE, '/virtual/clean.entity.ts');
    assert.equal(clean.length, 0);
  });
});
