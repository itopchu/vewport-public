#!/usr/bin/env node
/**
 * Phase 8 Track C — entity column audit.
 *
 * Flags any `@Column({...})` whose options object includes
 * `nullable: true` but lacks an explicit `type:` attribute. TypeORM
 * falls back to TypeScript reflection metadata when `type:` is
 * missing, which yields the literal `Object` for `T | null` unions
 * (because `Reflect.getMetadata('design:type', ...)` cannot represent
 * a union). The Postgres driver then throws
 * `DataTypeNotSupportedError: Data type "Object" ... is not supported`
 * during `DataSource#buildMetadatas()`, which prevents the api from
 * booting at all.
 *
 * The previous fix (Decision: 8.0 launch fix on `PreviewRecording`)
 * patched `mimeType` and `storageKey`. This audit guarantees nothing
 * else lurks in any `*.entity.ts` file under apps/api/src.
 *
 * Usage:
 *   pnpm audit:entity-columns
 *
 * Exit codes:
 *   0 — no offenders.
 *   1 — at least one column lacks an explicit type.
 *
 * Implementation note: regex-based on purpose. Loading a TypeScript
 * AST parser for ~20 files is overkill, and the multi-line, balanced
 * `[\s\S]*?` capture below handles the only shapes any contributor
 * actually writes (single-line and JSDoc-decorated multi-line decorators).
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const SCAN_ROOT_DEFAULT = resolve(REPO_ROOT, 'apps', 'api', 'src');

/**
 * The regex used to find offenders. Exported via shared module export
 * so the spec file can hit the matcher without re-running the script.
 */
export const COLUMN_DECORATOR_RE = /@Column\(\{([\s\S]*?)\}\)/g;
export const NULLABLE_TRUE_RE = /\bnullable:\s*true\b/;
export const EXPLICIT_TYPE_RE = /\btype:\s*['"`]/;

/**
 * @typedef {Object} Offender
 * @property {string} file Absolute path to the offending entity file.
 * @property {number} line 1-indexed line of the `@Column(` keyword.
 * @property {number} column 1-indexed column of the `@Column(` keyword.
 * @property {string} snippet First ~120 chars of the options block.
 */

/**
 * Recursively walk `root` and yield every file path matching `suffix`.
 * @param {string} root
 * @param {string} suffix
 * @returns {string[]}
 */
function walkFiles(root, suffix) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) continue;
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (name === 'node_modules' || name === 'dist' || name === '.turbo') {
          continue;
        }
        stack.push(full);
      } else if (st.isFile() && full.endsWith(suffix)) {
        out.push(full);
      }
    }
  }
  return out;
}

/**
 * Scan a single source string for offenders. Pure function, exported
 * for unit tests so they don't need to mock the filesystem.
 *
 * @param {string} text The full source of an entity file.
 * @param {string} file Absolute path used in the offender record.
 * @returns {Offender[]}
 */
export function findOffenders(text, file) {
  /** @type {Offender[]} */
  const offenders = [];
  COLUMN_DECORATOR_RE.lastIndex = 0;
  let match;
  while ((match = COLUMN_DECORATOR_RE.exec(text)) !== null) {
    const opts = match[1];
    if (!NULLABLE_TRUE_RE.test(opts)) continue;
    if (EXPLICIT_TYPE_RE.test(opts)) continue;
    const offset = match.index;
    const upTo = text.slice(0, offset);
    const line = upTo.split('\n').length;
    const lastNewline = upTo.lastIndexOf('\n');
    const column = lastNewline === -1 ? offset + 1 : offset - lastNewline;
    const snippet = opts.replace(/\s+/g, ' ').trim().slice(0, 120);
    offenders.push({ file, line, column, snippet });
  }
  return offenders;
}

async function main() {
  const scanRoot = process.env.ENTITIES_SCAN_ROOT
    ? resolve(process.env.ENTITIES_SCAN_ROOT)
    : SCAN_ROOT_DEFAULT;
  const files = walkFiles(scanRoot, '.entity.ts');
  /** @type {Offender[]} */
  const allOffenders = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    allOffenders.push(...findOffenders(text, file));
  }
  if (allOffenders.length > 0) {
    for (const o of allOffenders) {
      const rel = relative(REPO_ROOT, o.file).replace(/\\/g, '/');
      process.stderr.write(
        rel +
          ':' +
          o.line +
          ':' +
          o.column +
          ': @Column({ nullable: true ... }) missing explicit type:\n' +
          '  -> ' +
          o.snippet +
          '\n',
      );
    }
    process.stderr.write(
      '\n[audit:entity-columns] ' + allOffenders.length + ' offender(s) found\n',
    );
    process.exit(1);
    return;
  }
  process.stdout.write(
    '[audit:entity-columns] OK — ' +
      files.length +
      ' entity file(s) scanned, every nullable @Column has an explicit type:\n',
  );
  process.exit(0);
}

// Only run main() when invoked directly (not when imported by tests).
const ENTRY = process.argv[1] ? resolve(process.argv[1]) : '';
const SELF = fileURLToPath(import.meta.url);
if (ENTRY === SELF) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write('[audit:entity-columns] FATAL: ' + message + '\n');
    process.exit(1);
  });
}
