import { describe, expect, it } from 'vitest';
import { compareValues, nextSortState, sortRows } from '../sort';

/**
 * Phase 5 (ADR 192) — sorting. Covers the three-state cycle
 * (none → asc → desc → none) `SortableColumnHeader`/`useSectionSort` drive,
 * and the pure `sortRows` application over a fully-loaded row set.
 */
describe('nextSortState', () => {
  it('cycles a fresh column to ascending', () => {
    expect(nextSortState(null, 'name')).toEqual({ sortBy: 'name', sortOrder: 'asc' });
  });

  it('cycles ascending to descending on the same column', () => {
    const current = { sortBy: 'name', sortOrder: 'asc' as const };
    expect(nextSortState(current, 'name')).toEqual({ sortBy: 'name', sortOrder: 'desc' });
  });

  it('cycles descending back to none (clears) on the same column', () => {
    const current = { sortBy: 'name', sortOrder: 'desc' as const };
    expect(nextSortState(current, 'name')).toBeNull();
  });

  it('switching to a different column restarts at ascending, discarding the prior column', () => {
    const current = { sortBy: 'name', sortOrder: 'desc' as const };
    expect(nextSortState(current, 'updated')).toEqual({ sortBy: 'updated', sortOrder: 'asc' });
  });
});

describe('compareValues', () => {
  it('compares strings with a locale-aware collator', () => {
    expect(compareValues('a', 'b')).toBeLessThan(0);
    expect(compareValues('b', 'a')).toBeGreaterThan(0);
    expect(compareValues('a', 'a')).toBe(0);
  });

  it('compares numbers numerically', () => {
    expect(compareValues(1, 2)).toBeLessThan(0);
    expect(compareValues(10, 2)).toBeGreaterThan(0);
  });

  it('compares Dates by time', () => {
    const a = new Date('2026-01-01');
    const b = new Date('2026-06-01');
    expect(compareValues(a, b)).toBeLessThan(0);
  });

  it('treats mismatched/unresolved types as equal rather than throwing', () => {
    expect(compareValues(undefined, 'x')).toBe(0);
    expect(compareValues(1, 'x')).toBe(0);
  });
});

interface Row {
  id: string;
  name: string;
  count: number;
}

const ROWS: Row[] = [
  { id: 'c', name: 'Charlie', count: 3 },
  { id: 'a', name: 'Alpha', count: 1 },
  { id: 'b', name: 'Bravo', count: 2 },
];

const ACCESSORS = {
  name: (r: Row) => r.name,
  count: (r: Row) => r.count,
};

describe('sortRows', () => {
  it('returns the same array reference when there is no active sort', () => {
    const result = sortRows(ROWS, null, ACCESSORS);
    expect(result).toBe(ROWS);
  });

  it('returns the same array reference when the column has no registered accessor', () => {
    const result = sortRows(ROWS, { sortBy: 'unknown', sortOrder: 'asc' }, ACCESSORS);
    expect(result).toBe(ROWS);
  });

  it('sorts ascending by the resolved column', () => {
    const result = sortRows(ROWS, { sortBy: 'name', sortOrder: 'asc' }, ACCESSORS);
    expect(result.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('sorts descending by the resolved column', () => {
    const result = sortRows(ROWS, { sortBy: 'count', sortOrder: 'desc' }, ACCESSORS);
    expect(result.map((r) => r.id)).toEqual(['c', 'b', 'a']);
  });

  it('does not mutate the input array', () => {
    const before = ROWS.map((r) => r.id);
    sortRows(ROWS, { sortBy: 'name', sortOrder: 'desc' }, ACCESSORS);
    expect(ROWS.map((r) => r.id)).toEqual(before);
  });
});
