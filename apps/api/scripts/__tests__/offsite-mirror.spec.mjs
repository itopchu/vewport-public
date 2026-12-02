/**
 * Tests for `scripts/offsite-mirror.mjs` pure helpers.
 *
 * Run with:
 *   node --test scripts/__tests__/offsite-mirror.spec.mjs
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { needsCopy } from '../offsite-mirror.mjs';

test('needsCopy: target missing => copy', () => {
  assert.equal(needsCopy({ Size: 100 }, null), true);
  assert.equal(needsCopy({ Size: 100 }, undefined), true);
});

test('needsCopy: same size => skip', () => {
  assert.equal(needsCopy({ Size: 2048 }, { ContentLength: 2048 }), false);
});

test('needsCopy: zero-byte object that already exists at zero bytes => skip', () => {
  assert.equal(needsCopy({ Size: 0 }, { ContentLength: 0 }), false);
});

test('needsCopy: differing size => copy', () => {
  assert.equal(needsCopy({ Size: 4096 }, { ContentLength: 2048 }), true);
  assert.equal(needsCopy({ Size: 1 }, { ContentLength: 0 }), true);
});

test('needsCopy: unknown source size => copy (cannot prove identical)', () => {
  assert.equal(needsCopy({}, { ContentLength: 100 }), true);
  assert.equal(needsCopy({ Size: undefined }, { ContentLength: 100 }), true);
});

test('needsCopy: unknown target size => copy (cannot prove identical)', () => {
  assert.equal(needsCopy({ Size: 100 }, {}), true);
  assert.equal(needsCopy({ Size: 100 }, { ContentLength: undefined }), true);
});
