import { describe, expect, it } from 'vitest';
import { selectionCoverageHint } from '../selection-coverage';

/**
 * Phase 5 (ADR 192) — select-all-matching honesty. A header "select all"
 * checkbox can only reach LOADED rows; with an active filter and a large
 * org that can be a small fraction of the server-side match. This is the
 * pure decision logic `BulkActionBar`'s `coverageHint` and the hand-rolled
 * `/media` bulk toolbar both consume.
 */
describe('selectionCoverageHint', () => {
  it('is null when nothing is selected', () => {
    expect(
      selectionCoverageHint({ selectedCount: 0, loadedCount: 50, totalMatching: 900, hasMore: true }),
    ).toBeNull();
  });

  it('is null for an ordinary partial in-page selection (not a select-all)', () => {
    // 12 of 50 loaded selected — the operator picked a few rows, not
    // "select all" — this is not the footgun the hint exists for.
    expect(
      selectionCoverageHint({ selectedCount: 12, loadedCount: 50, totalMatching: 900, hasMore: true }),
    ).toBeNull();
  });

  it('is null when every loaded row is selected but nothing more matches', () => {
    expect(
      selectionCoverageHint({ selectedCount: 50, loadedCount: 50, totalMatching: 50, hasMore: false }),
    ).toBeNull();
  });

  it('returns an EXACT hint when a server total is known and exceeds the selection', () => {
    // This is the brief's literal footgun: 50 selected, 900 actually match.
    expect(
      selectionCoverageHint({ selectedCount: 50, loadedCount: 50, totalMatching: 900, hasMore: true }),
    ).toEqual({ kind: 'exact', selected: 50, total: 900 });
  });

  it('returns an APPROXIMATE hint when more rows exist but no total is known', () => {
    // Designs' cursor-only list page: hasNextPage is true, but there is no
    // server total to report — never fabricate one.
    expect(
      selectionCoverageHint({ selectedCount: 24, loadedCount: 24, totalMatching: null, hasMore: true }),
    ).toEqual({ kind: 'approximate', selected: 24 });
  });

  it('prefers the exact hint over approximate when both a total and hasMore are present', () => {
    expect(
      selectionCoverageHint({ selectedCount: 20, loadedCount: 20, totalMatching: 45, hasMore: true }),
    ).toEqual({ kind: 'exact', selected: 20, total: 45 });
  });

  it('is null when the selection already covers the known total exactly', () => {
    expect(
      selectionCoverageHint({ selectedCount: 45, loadedCount: 45, totalMatching: 45, hasMore: false }),
    ).toBeNull();
  });
});
